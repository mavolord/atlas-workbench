import { extname, join } from 'node:path';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import type { PlistValue } from '@jeansoft/cocos-atlas-tool' with { 'resolution-mode': 'import' };
import { commitFiles, FileRollbackError, readOptional } from '../atlas/files';
import { fileName, frameStem, nameKey } from '../atlas/names';
import { getMeta, isAtlasFrame, owner, query, refresh, stagingRoot } from './assets';
import { target } from './operations';
import { prepareFrameReferences } from './frame-references';

export type RenameRequest = { uuid: string; name: string; atlas: string };

export async function readRenameRequest(uuid: string): Promise<RenameRequest> {
    if (!isAtlasFrame(await query(uuid))) throw new Error('请选择一张图集子图。');
    const path = await target(owner(uuid));
    const meta = await getMeta(path);
    const frame = Object.values(meta.subMetas).find(item => item.uuid === uuid && item.importer === 'sprite-frame');
    if (!frame) throw new Error('子图已不存在，请刷新图集后重试。');
    return { uuid, name: frame.name, atlas: path };
}

/** Creator derives atlas subasset UUIDs from names. Migrate references within the rename transaction. */
export async function renameFrame(uuid: string, input: string, expectedName: string, progress: (status: string) => void = () => {}): Promise<boolean> {
    const request = await readRenameRequest(uuid);
    if (request.name !== expectedName) throw new Error('子图名称在编辑期间发生变化，请重新打开重命名面板。');
    const name = fileName(input.trim().replace(/\.png$/i, ''));
    if (name === request.name) return true;
    const path = request.atlas;
    const metaPath = `${path}.meta`;
    const [plist, metaBytes] = await Promise.all([readOptional(path), readOptional(metaPath)]);
    if (!plist || !metaBytes) throw new Error('找不到图集或 meta 文件。');
    const before = JSON.parse(metaBytes.toString('utf8')) as Awaited<ReturnType<typeof getMeta>>;
    // AssetDB injects empty root labels that need not exist on disk. Do not persist them.
    // JSON normalization also handles objects returned from another JS context.
    const cached = JSON.parse(JSON.stringify(await getMeta(path))) as typeof before;
    for (const key of ['displayName', 'id', 'name'] as const) {
        if (!(key in before) && cached[key] === '') delete cached[key];
    }
    if (!isDeepStrictEqual(cached, before)) {
        throw new Error('图集 meta 尚未同步，请刷新后重试。');
    }
    const frames = Object.values(before.subMetas).filter(frame => frame.importer === 'sprite-frame');
    if (frames.some(frame => frame.uuid !== uuid && nameKey(frame.name) === nameKey(name))) {
        throw new Error(`图集中已有同名子图：${name}`);
    }
    const { parsePlist } = await import('@jeansoft/cocos-atlas-tool');
    const document = parsePlist(plist.toString('utf8')) as Record<string, PlistValue>;
    const entries = document.frames as Record<string, PlistValue>;
    if (!entries || typeof entries !== 'object' || Array.isArray(entries)) throw new Error('图集 frames 字典无效。');
    const keys = Object.keys(entries).filter(key => frameStem(key) === request.name);
    if (keys.length !== 1) throw new Error('子图与 plist 记录不一致，请刷新图集后重试。');
    const oldKey = keys[0];
    const suffix = extname(oldKey) || (extname(name) ? '.png' : '');
    const newKey = fileName(name + suffix);
    if (Object.keys(entries).some(key => key !== oldKey && nameKey(frameStem(key)) === nameKey(name))) {
        throw new Error(`图集中已有同名子图：${name}`);
    }
    document.frames = Object.fromEntries(Object.entries(entries).map(([key, value]) => [key === oldKey ? newKey : key, value]));
    const metadata = document.metadata as Record<string, PlistValue> | undefined;
    if (metadata && typeof metadata === 'object') delete metadata.smartupdate;
    const { build } = await import('plist');
    const nextPlist = Buffer.from(build(document));
    const nextMeta = structuredClone(before);
    const [previousId, renamed] = Object.entries(nextMeta.subMetas).find(([, frame]) => frame.uuid === uuid)!;
    const nextId = Editor.Utils.UUID.nameToSubId(name);
    if (nextId !== previousId && nextMeta.subMetas[nextId]) throw new Error('新名称与已有子资源 ID 冲突。');
    // The importer looks up settings by the name-derived key. UUID itself is
    // regenerated during import; retain the actual returned ID via reference migration.
    delete nextMeta.subMetas[previousId];
    nextMeta.subMetas[nextId] = renamed;
    renamed.name = name;
    if (renamed.displayName) renamed.displayName = name;
    const references = await prepareFrameReferences(uuid, progress);
    const stage = await stagingRoot();
    const nextMetaBytes = Buffer.from(JSON.stringify(nextMeta, null, 2));
    let metadataChanged = false;
    let importedMetaBytes: Buffer | undefined;
    let referenceRecoveryFailure: FileRollbackError | undefined;
    const backupOriginal = async () => {
        const backup = await mkdtemp(join(stage, 'rename-recovery-'));
        await writeFile(join(backup, 'original.plist'), plist);
        await writeFile(join(backup, 'original.meta'), metaBytes);
        await writeFile(join(backup, 'target.txt'), path);
        return backup;
    };
    try {
        await commitFiles([{ path, before: plist, data: nextPlist }], stage, async () => {
            // The importer owns meta and may rewrite it on every refresh. Keep its recovery
            // separate from the plist byte transaction, whose output the importer does not edit.
            await commitFiles([{ path: metaPath, before: metaBytes, data: nextMetaBytes }], stage);
            metadataChanged = true;
            try { await refresh(path); }
            finally { importedMetaBytes = await readOptional(metaPath); }
            const imported = JSON.parse(JSON.stringify(await getMeta(path))) as typeof before;
            const now = Object.values(imported.subMetas).filter(frame => frame.importer === 'sprite-frame');
            if (imported.uuid !== before.uuid || now.length !== frames.length) throw new Error('重命名后图集身份或子图数量变化。');
            for (const frame of frames) {
                const current = now.find(item => item.name === (frame.uuid === uuid ? name : frame.name));
                if (!current || (frame.uuid !== uuid && current.uuid !== frame.uuid) || !isDeepStrictEqual(current.userData, frame.userData)) {
                    const changed = [...new Set([...Object.keys(frame.userData ?? {}), ...Object.keys(current?.userData ?? {})])]
                        .filter(key => !isDeepStrictEqual(frame.userData?.[key], current?.userData?.[key]));
                    throw new Error(`重命名后子图 UUID 或设置变化，已中止：${frame.name}（${frame.uuid} → ${current?.uuid ?? '未找到'}；${changed.join(', ')}）`);
                }
            }
            const newUuid = now.find(item => item.name === name)!.uuid;
            const asset = await query(newUuid);
            if (!isAtlasFrame(asset) || owner(newUuid) !== before.uuid) throw new Error('重命名后的子图无法解析。');
            try { await references.apply(newUuid, stage); }
            catch (error) {
                if (!(error instanceof FileRollbackError)) throw error;
                // Some references may still use the new UUID if rollback itself failed.
                // Retain the renamed atlas and explicit source backups for manual recovery.
                const backup = await backupOriginal();
                referenceRecoveryFailure = new FileRollbackError(`${error}\n重命名引用恢复不完整，已保留新图集；原图集备份：${backup}`);
            }
        });
    } catch (error) {
        if (metadataChanged) {
            try {
                if (!(await readOptional(path))?.equals(plist)) throw new Error('plist 回退未完成，请保留事务备份。');
                const current = await readOptional(metaPath);
                const expected = importedMetaBytes ?? nextMetaBytes;
                if (!current?.equals(expected)) throw new Error('图集 meta 在恢复前被再次修改。');
                await commitFiles([{ path: metaPath, before: current, data: metaBytes }], stage);
                await refresh(path);
                const restored = JSON.parse(JSON.stringify(await getMeta(path))) as typeof before;
                if (restored.uuid !== before.uuid || frames.some(frame =>
                    !Object.values(restored.subMetas).some(item => item.uuid === frame.uuid && item.name === frame.name
                        && isDeepStrictEqual(item.userData, frame.userData)))) {
                    throw new Error('回退后子图名称或 UUID 校验失败。');
                }
                await references.refreshRestored();
            } catch (recoveryError) {
                const backup = await backupOriginal();
                throw new FileRollbackError(`${error}\n图集恢复失败：${recoveryError}\n原图集备份：${backup}`);
            }
        }
        throw error;
    }
    if (referenceRecoveryFailure) throw referenceRecoveryFailure;
    return true;
}
