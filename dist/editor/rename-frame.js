"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.readRenameRequest = readRenameRequest;
exports.renameFrame = renameFrame;
const node_path_1 = require("node:path");
const promises_1 = require("node:fs/promises");
const node_util_1 = require("node:util");
const files_1 = require("../atlas/files");
const names_1 = require("../atlas/names");
const assets_1 = require("./assets");
const operations_1 = require("./operations");
const frame_references_1 = require("./frame-references");
async function readRenameRequest(uuid) {
    if (!(0, assets_1.isAtlasFrame)(await (0, assets_1.query)(uuid)))
        throw new Error('请选择一张图集子图。');
    const path = await (0, operations_1.target)((0, assets_1.owner)(uuid));
    const meta = await (0, assets_1.getMeta)(path);
    const frame = Object.values(meta.subMetas).find(item => item.uuid === uuid && item.importer === 'sprite-frame');
    if (!frame)
        throw new Error('子图已不存在，请刷新图集后重试。');
    return { uuid, name: frame.name, atlas: path };
}
/** Creator derives atlas subasset UUIDs from names. Migrate references within the rename transaction. */
async function renameFrame(uuid, input, expectedName, progress = () => { }) {
    const request = await readRenameRequest(uuid);
    if (request.name !== expectedName)
        throw new Error('子图名称在编辑期间发生变化，请重新打开重命名面板。');
    const name = (0, names_1.fileName)(input.trim().replace(/\.png$/i, ''));
    if (name === request.name)
        return true;
    const path = request.atlas;
    const metaPath = `${path}.meta`;
    const [plist, metaBytes] = await Promise.all([(0, files_1.readOptional)(path), (0, files_1.readOptional)(metaPath)]);
    if (!plist || !metaBytes)
        throw new Error('找不到图集或 meta 文件。');
    const before = JSON.parse(metaBytes.toString('utf8'));
    // AssetDB injects empty root labels that need not exist on disk. Do not persist them.
    // JSON normalization also handles objects returned from another JS context.
    const cached = JSON.parse(JSON.stringify(await (0, assets_1.getMeta)(path)));
    for (const key of ['displayName', 'id', 'name']) {
        if (!(key in before) && cached[key] === '')
            delete cached[key];
    }
    if (!(0, node_util_1.isDeepStrictEqual)(cached, before)) {
        throw new Error('图集 meta 尚未同步，请刷新后重试。');
    }
    const frames = Object.values(before.subMetas).filter(frame => frame.importer === 'sprite-frame');
    if (frames.some(frame => frame.uuid !== uuid && (0, names_1.nameKey)(frame.name) === (0, names_1.nameKey)(name))) {
        throw new Error(`图集中已有同名子图：${name}`);
    }
    const { parsePlist } = await import('@jeansoft/cocos-atlas-tool');
    const document = parsePlist(plist.toString('utf8'));
    const entries = document.frames;
    if (!entries || typeof entries !== 'object' || Array.isArray(entries))
        throw new Error('图集 frames 字典无效。');
    const keys = Object.keys(entries).filter(key => (0, names_1.frameStem)(key) === request.name);
    if (keys.length !== 1)
        throw new Error('子图与 plist 记录不一致，请刷新图集后重试。');
    const oldKey = keys[0];
    const suffix = (0, node_path_1.extname)(oldKey) || ((0, node_path_1.extname)(name) ? '.png' : '');
    const newKey = (0, names_1.fileName)(name + suffix);
    if (Object.keys(entries).some(key => key !== oldKey && (0, names_1.nameKey)((0, names_1.frameStem)(key)) === (0, names_1.nameKey)(name))) {
        throw new Error(`图集中已有同名子图：${name}`);
    }
    document.frames = Object.fromEntries(Object.entries(entries).map(([key, value]) => [key === oldKey ? newKey : key, value]));
    const metadata = document.metadata;
    if (metadata && typeof metadata === 'object')
        delete metadata.smartupdate;
    const { build } = await import('plist');
    const nextPlist = Buffer.from(build(document));
    const nextMeta = structuredClone(before);
    const [previousId, renamed] = Object.entries(nextMeta.subMetas).find(([, frame]) => frame.uuid === uuid);
    const nextId = Editor.Utils.UUID.nameToSubId(name);
    if (nextId !== previousId && nextMeta.subMetas[nextId])
        throw new Error('新名称与已有子资源 ID 冲突。');
    // The importer looks up settings by the name-derived key. UUID itself is
    // regenerated during import; retain the actual returned ID via reference migration.
    delete nextMeta.subMetas[previousId];
    nextMeta.subMetas[nextId] = renamed;
    renamed.name = name;
    if (renamed.displayName)
        renamed.displayName = name;
    const references = await (0, frame_references_1.prepareFrameReferences)(uuid, progress);
    const stage = await (0, assets_1.stagingRoot)();
    const nextMetaBytes = Buffer.from(JSON.stringify(nextMeta, null, 2));
    let metadataChanged = false;
    let importedMetaBytes;
    let referenceRecoveryFailure;
    const backupOriginal = async () => {
        const backup = await (0, promises_1.mkdtemp)((0, node_path_1.join)(stage, 'rename-recovery-'));
        await (0, promises_1.writeFile)((0, node_path_1.join)(backup, 'original.plist'), plist);
        await (0, promises_1.writeFile)((0, node_path_1.join)(backup, 'original.meta'), metaBytes);
        await (0, promises_1.writeFile)((0, node_path_1.join)(backup, 'target.txt'), path);
        return backup;
    };
    try {
        await (0, files_1.commitFiles)([{ path, before: plist, data: nextPlist }], stage, async () => {
            // The importer owns meta and may rewrite it on every refresh. Keep its recovery
            // separate from the plist byte transaction, whose output the importer does not edit.
            await (0, files_1.commitFiles)([{ path: metaPath, before: metaBytes, data: nextMetaBytes }], stage);
            metadataChanged = true;
            try {
                await (0, assets_1.refresh)(path);
            }
            finally {
                importedMetaBytes = await (0, files_1.readOptional)(metaPath);
            }
            const imported = JSON.parse(JSON.stringify(await (0, assets_1.getMeta)(path)));
            const now = Object.values(imported.subMetas).filter(frame => frame.importer === 'sprite-frame');
            if (imported.uuid !== before.uuid || now.length !== frames.length)
                throw new Error('重命名后图集身份或子图数量变化。');
            for (const frame of frames) {
                const current = now.find(item => item.name === (frame.uuid === uuid ? name : frame.name));
                if (!current || (frame.uuid !== uuid && current.uuid !== frame.uuid) || !(0, node_util_1.isDeepStrictEqual)(current.userData, frame.userData)) {
                    const changed = [...new Set([...Object.keys(frame.userData ?? {}), ...Object.keys(current?.userData ?? {})])]
                        .filter(key => !(0, node_util_1.isDeepStrictEqual)(frame.userData?.[key], current?.userData?.[key]));
                    throw new Error(`重命名后子图 UUID 或设置变化，已中止：${frame.name}（${frame.uuid} → ${current?.uuid ?? '未找到'}；${changed.join(', ')}）`);
                }
            }
            const newUuid = now.find(item => item.name === name).uuid;
            const asset = await (0, assets_1.query)(newUuid);
            if (!(0, assets_1.isAtlasFrame)(asset) || (0, assets_1.owner)(newUuid) !== before.uuid)
                throw new Error('重命名后的子图无法解析。');
            try {
                await references.apply(newUuid, stage);
            }
            catch (error) {
                if (!(error instanceof files_1.FileRollbackError))
                    throw error;
                // Some references may still use the new UUID if rollback itself failed.
                // Retain the renamed atlas and explicit source backups for manual recovery.
                const backup = await backupOriginal();
                referenceRecoveryFailure = new files_1.FileRollbackError(`${error}\n重命名引用恢复不完整，已保留新图集；原图集备份：${backup}`);
            }
        });
    }
    catch (error) {
        if (metadataChanged) {
            try {
                if (!(await (0, files_1.readOptional)(path))?.equals(plist))
                    throw new Error('plist 回退未完成，请保留事务备份。');
                const current = await (0, files_1.readOptional)(metaPath);
                const expected = importedMetaBytes ?? nextMetaBytes;
                if (!current?.equals(expected))
                    throw new Error('图集 meta 在恢复前被再次修改。');
                await (0, files_1.commitFiles)([{ path: metaPath, before: current, data: metaBytes }], stage);
                await (0, assets_1.refresh)(path);
                const restored = JSON.parse(JSON.stringify(await (0, assets_1.getMeta)(path)));
                if (restored.uuid !== before.uuid || frames.some(frame => !Object.values(restored.subMetas).some(item => item.uuid === frame.uuid && item.name === frame.name
                    && (0, node_util_1.isDeepStrictEqual)(item.userData, frame.userData)))) {
                    throw new Error('回退后子图名称或 UUID 校验失败。');
                }
                await references.refreshRestored();
            }
            catch (recoveryError) {
                const backup = await backupOriginal();
                throw new files_1.FileRollbackError(`${error}\n图集恢复失败：${recoveryError}\n原图集备份：${backup}`);
            }
        }
        throw error;
    }
    if (referenceRecoveryFailure)
        throw referenceRecoveryFailure;
    return true;
}
