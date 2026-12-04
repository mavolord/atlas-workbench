import { mkdtemp, rm, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, sep } from 'node:path';
import type { IAssetMeta } from '@cocos/creator-types/editor/packages/asset-db/@types/public';
import type { ISceneDisplayInfo } from '@cocos/creator-types/editor/packages/scene/@types/cce/3d/manager/multi-scene/multi-assets';
import type { message as SceneMessages } from '@cocos/creator-types/editor/packages/scene/@types/message';
import { commitFiles, FileRollbackError, readOptional } from '../atlas/files';
import { frameStem } from '../atlas/names';
import { getMeta, projectAssetPath, query, refresh, stagingRoot } from './assets';
import { t } from './messages';
import { confirm } from './operations';
import { findReferences, rewriteReferences, uuidSpellings } from './reference-migration';

declare global {
    interface EditorMessageMaps {
        scene: EditorMessageMapsScene;
    }
    interface EditorMessageMapsScene extends SceneMessages {
        'multi-scene-query': { params: []; result: ISceneDisplayInfo[] };
    }
}

export const spriteSettings = ['borderLeft', 'borderRight', 'borderTop', 'borderBottom', 'pivotX', 'pivotY', 'pixelsToUnit', 'packable'];
export type ConversionSource = { path: string; metaPath: string; data: Buffer; metaBytes: Buffer; meta: IAssetMeta };
type Conversion = {
    root: string; bundle: string; sources: ConversionSource[]; oldFrames: ReadonlySet<string>; atlas?: string;
    title: string; destination: string; count: number; progress: (status: string) => void;
    create: (stage: string, written: Map<string, Buffer>) => Promise<Map<string, string>>;
};

export async function bundleDirectory(root: string, file: string): Promise<string> {
    for (let dir = dirname(file); dir !== root; dir = dirname(dir)) {
        if (dir === join(root, 'resources')) return dir;
        const meta = await readOptional(`${dir}.meta`);
        if (meta && (JSON.parse(meta.toString()) as IAssetMeta).userData?.isBundle) return dir;
    }
    return root;
}

export async function checkEditorScenes(files: ReadonlyMap<string, unknown>): Promise<void> {
    const [dirty, tabs] = await Promise.all([
        Editor.Message.request('scene', 'query-dirty'),
        Editor.Message.request('scene', 'multi-scene-query'),
    ]);
    if (typeof dirty !== 'boolean' || !Array.isArray(tabs)) throw new Error('无法确认 Creator 的场景编辑状态。');
    if (dirty || tabs.some(tab => tab.dirty)) throw new Error('请先保存正在编辑的场景和 Prefab，再执行图集操作。');
    const open = tabs.filter(tab => files.has(tab.uuid));
    if (open.length) throw new Error(`请先关闭以下需要迁移的场景或 Prefab：\n${open.map(tab => tab.url || tab.name).join('\n')}`);
}

export async function checkAssetUsers(ids: ReadonlySet<string>, allowed: ReadonlySet<string>, progress: (status: string) => void): Promise<void> {
    const keys = [...ids];
    for (let offset = 0; offset < keys.length; offset += 6) {
        const batch = keys.slice(offset, offset + 6);
        const queried = await Promise.all(batch.map(id => Editor.Message.request('asset-db', 'query-asset-users', id, 'all')));
        const blocked = new Set<string>();
        for (const [index, users] of queried.entries()) {
            if (!Array.isArray(users)) throw new Error(`无法核对原图引用：${batch[index]}`);
            for (const user of users) if (!allowed.has(user)) blocked.add(user);
        }
        if (blocked.size) {
            const labels = await Promise.all([...blocked].map(async uuid => (await Editor.Message.request('asset-db', 'query-asset-info', uuid))?.url ?? uuid));
            throw new Error(`Creator 仍检测到无法迁移的原图引用：\n${labels.join('\n')}`);
        }
        progress(`${t('convertCheckDatabase')} ${offset + batch.length}/${keys.length}`);
    }
}

async function deleteSources(
    sources: readonly ConversionSource[], oldIds: ReadonlySet<string>, stage: string, verify: () => Promise<void>,
): Promise<void> {
    const backup = await mkdtemp(join(stage, 'convert-sources-'));
    const originals = sources.flatMap(source => [
        // Restore meta before the asset file so AssetDB can recover the original UUIDs.
        { path: source.metaPath, data: source.metaBytes },
        { path: source.path, data: source.data },
    ]);
    let deletionStarted = false;
    let preserveBackup = false;
    try {
        for (const [index, file] of originals.entries()) {
            if (!(await readOptional(file.path))?.equals(file.data)) throw new Error(`源文件在转换期间发生变化：${file.path}`);
            await writeFile(join(backup, `${index}-${basename(file.path)}`), file.data);
        }
        await writeFile(join(backup, 'paths.json'), JSON.stringify(originals.map(file => file.path), null, 2));
        await verify();
        for (const source of sources) {
            if (!(await readOptional(source.path))?.equals(source.data) || !(await readOptional(source.metaPath))?.equals(source.metaBytes)) {
                throw new Error(`源文件在转换期间发生变化：${source.path}`);
            }
            deletionStarted = true;
            if (!await Editor.Message.request('asset-db', 'delete-asset', source.meta.uuid)
                || await readOptional(source.path) || await readOptional(source.metaPath)) {
                throw new Error(`Creator 未能删除源图和 meta：${source.path}`);
            }
        }
        for (const id of oldIds) {
            if (await Editor.Message.request('asset-db', 'query-asset-info', id)) {
                throw new Error(`Creator 仍在使用已删除的源资源：${id}`);
            }
        }
        await verify();
    } catch (error) {
        if (deletionStarted) {
            try {
                const missing = [];
                for (const file of originals) {
                    const current = await readOptional(file.path);
                    if (!current) missing.push(file);
                    else if (!current.equals(file.data)) throw new Error(`原路径已被修改：${file.path}`);
                }
                await commitFiles(missing, stage);
                for (const source of [...sources].reverse()) {
                    await refresh(source.path);
                    const restored = await getMeta(source.path);
                    const restoredIds = new Set(Object.values(restored.subMetas ?? {}).map(asset => asset.uuid));
                    if (restored.uuid !== source.meta.uuid || Object.values(source.meta.subMetas ?? {}).some(asset => !restoredIds.has(asset.uuid))) {
                        throw new Error(`源图 UUID 恢复失败：${source.path}`);
                    }
                }
            } catch (restoreError) {
                preserveBackup = true;
                throw new FileRollbackError(`${error}\n原图恢复未完成，备份目录：${backup}\n${restoreError}`);
            }
        }
        throw error;
    } finally {
        if (!preserveBackup) await rm(backup, { recursive: true, force: true }).catch(error => console.warn(error));
    }
}

async function discardTargets(written: ReadonlyMap<string, Buffer>): Promise<void> {
    for (const [path, data] of written) {
        const current = await readOptional(path);
        if (current && !current.equals(data)) throw new Error(`输出资源在转换期间发生变化：${path}`);
        const asset = await Editor.Message.request('asset-db', 'query-asset-info', path);
        if (asset && !await Editor.Message.request('asset-db', 'delete-asset', asset.uuid)) {
            throw new Error(`Creator 未能清理输出资源：${path}`);
        }
        // If import failed before registration, only the operation's newly created files exist here.
        for (const file of [path, `${path}.meta`]) {
            if (await readOptional(file)) await unlink(file);
        }
    }
}

export async function migrateAssets({ root, bundle, sources, oldFrames, atlas, title, destination, count, progress, create }: Conversion): Promise<boolean> {
    const oldIds = new Set(sources.flatMap(source => [source.meta.uuid, ...Object.values(source.meta.subMetas ?? {}).map(sub => sub.uuid)]));
    const sourceIds = new Map([...oldIds].flatMap(id => uuidSpellings(id).map(alias => [alias, id] as const)));
    const ownMetas = new Set(sources.map(source => source.metaPath));
    const literals = new Set<string>();
    for (const source of sources) {
        const assetPath = relative(root, source.path).split(sep).join('/');
        const bundlePath = relative(bundle, source.path).split(sep).join('/');
        const stem = frameStem(bundlePath);
        for (const literal of [`db://assets/${assetPath}`, `db://assets/${assetPath}/spriteFrame`, `db://assets/${assetPath}/texture`,
            `assets/${assetPath}`, `${stem}/spriteFrame`, `${stem}/texture`]) literals.add(literal);
        if (bundle !== root || stem.includes('/')) literals.add(stem);
    }
    const scanInput = { root, sources: sourceIds, frames: oldFrames, ownMetas, pathLiterals: literals, atlas };
    const scanStarted = Date.now();
    progress(t('convertScanFiles'));
    const initial = await findReferences(scanInput, count => progress(`${t('convertScanFiles')} · ${count}`));
    console.info(`[atlas-workbench] Initial reference scan: ${initial.read} files in ${Date.now() - scanStarted} ms`);
    const references = initial.files;
    const users = new Map<string, (typeof references)[number]>();
    for (const file of references) {
        const asset = await query(file.path);
        await projectAssetPath(asset);
        users.set(asset.uuid, file);
    }
    await checkEditorScenes(users);
    progress(t('convertCheckDatabase'));
    await checkAssetUsers(oldIds, new Set([...oldIds, ...users.keys()]), progress);
    const listed = [...sources.map(source => relative(root, source.path)), ...references.map(file => relative(root, file.path))];
    const detail = [relative(root, destination), `PNG × ${count} · Prefab / Scene × ${references.length}`,
        ...listed.slice(0, 20), ...(listed.length > 20 ? [`… +${listed.length - 20}`] : [])].join('\n');
    progress(t('convertAwaitConfirmation'));
    if (!await confirm(title, detail)) return false;
    await checkEditorScenes(users);
    const stage = await stagingRoot();
    const written = new Map<string, Buffer>();
    let migrationFailure: { cause: unknown } | undefined;
    try {
        const replacements = await create(stage, written);
        if (replacements.size !== oldFrames.size || [...oldFrames].some(id => !replacements.has(id))
            || new Set(replacements.values()).size !== oldFrames.size || [...replacements.values()].some(id => oldIds.has(id))) {
            throw new Error('新资源的 SpriteFrame 映射不完整。');
        }
        progress(t('convertMigrateReferences'));
        const writes = references.map(file => rewriteReferences(file, sourceIds, replacements, atlas));
        await checkEditorScenes(users);
        await commitFiles(writes, stage, async () => {
            for (const [index, file] of writes.entries()) {
                await refresh(file.path);
                progress(`${t('convertMigrateReferences')} ${index + 1}/${writes.length}`);
            }
            for (const [uuid, file] of users) {
                const dependencies = await Editor.Message.request('asset-db', 'query-asset-dependencies', uuid);
                if (!Array.isArray(dependencies) || [...file.frames.keys()].some(id => !dependencies.includes(replacements.get(id)!))) {
                    throw new Error(`Creator 未识别迁移后的图片引用：${file.path}`);
                }
            }
            const verifyWrites = async () => {
                for (const file of writes) {
                    if (!(await readOptional(file.path))?.equals(file.data)) throw new Error(`资源在迁移期间发生变化：${file.path}`);
                }
                await checkEditorScenes(users);
            };
            const recheckStarted = Date.now();
            progress(t('convertRecheckFiles'));
            const remaining = await findReferences({ ...scanInput, previous: initial.snapshot }, count =>
                progress(`${t('convertRecheckFiles')} · ${count}`));
            console.info(`[atlas-workbench] Reference recheck: ${remaining.read}/${remaining.visited} files read in ${Date.now() - recheckStarted} ms`);
            if (remaining.files.length) throw new Error(`仍存在原图引用：${remaining.files[0].path}`);
            progress(t('convertCheckDatabase'));
            await checkAssetUsers(oldIds, oldIds, progress);
            try {
                progress(t('convertDeleteSources'));
                await deleteSources(sources, oldIds, stage, verifyWrites);
            } catch (error) {
                // Keep migrated references live if restoring the original sources failed.
                if (!(error instanceof FileRollbackError)) throw error;
                migrationFailure = { cause: error };
            }
        });
    } catch (error) {
        migrationFailure = { cause: error };
    }
    if (migrationFailure) {
        progress(t('convertRestore'));
        const { cause } = migrationFailure;
        try {
            for (const file of references) await refresh(file.path);
            if (!(cause instanceof FileRollbackError)) await discardTargets(written);
        } catch (recoveryError) {
            throw new Error(`${cause}\nCreator 恢复资源失败：${recoveryError}`);
        }
        throw cause;
    }
    return true;
}
