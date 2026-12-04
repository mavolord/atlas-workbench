"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.spriteSettings = void 0;
exports.bundleDirectory = bundleDirectory;
exports.checkEditorScenes = checkEditorScenes;
exports.checkAssetUsers = checkAssetUsers;
exports.migrateAssets = migrateAssets;
const promises_1 = require("node:fs/promises");
const node_path_1 = require("node:path");
const files_1 = require("../atlas/files");
const names_1 = require("../atlas/names");
const assets_1 = require("./assets");
const messages_1 = require("./messages");
const operations_1 = require("./operations");
const reference_migration_1 = require("./reference-migration");
exports.spriteSettings = ['borderLeft', 'borderRight', 'borderTop', 'borderBottom', 'pivotX', 'pivotY', 'pixelsToUnit', 'packable'];
async function bundleDirectory(root, file) {
    for (let dir = (0, node_path_1.dirname)(file); dir !== root; dir = (0, node_path_1.dirname)(dir)) {
        if (dir === (0, node_path_1.join)(root, 'resources'))
            return dir;
        const meta = await (0, files_1.readOptional)(`${dir}.meta`);
        if (meta && JSON.parse(meta.toString()).userData?.isBundle)
            return dir;
    }
    return root;
}
async function checkEditorScenes(files) {
    const [dirty, tabs] = await Promise.all([
        Editor.Message.request('scene', 'query-dirty'),
        Editor.Message.request('scene', 'multi-scene-query'),
    ]);
    if (typeof dirty !== 'boolean' || !Array.isArray(tabs))
        throw new Error('无法确认 Creator 的场景编辑状态。');
    if (dirty || tabs.some(tab => tab.dirty))
        throw new Error('请先保存正在编辑的场景和 Prefab，再执行图集操作。');
    const open = tabs.filter(tab => files.has(tab.uuid));
    if (open.length)
        throw new Error(`请先关闭以下需要迁移的场景或 Prefab：\n${open.map(tab => tab.url || tab.name).join('\n')}`);
}
async function checkAssetUsers(ids, allowed, progress) {
    const keys = [...ids];
    for (let offset = 0; offset < keys.length; offset += 6) {
        const batch = keys.slice(offset, offset + 6);
        const queried = await Promise.all(batch.map(id => Editor.Message.request('asset-db', 'query-asset-users', id, 'all')));
        const blocked = new Set();
        for (const [index, users] of queried.entries()) {
            if (!Array.isArray(users))
                throw new Error(`无法核对原图引用：${batch[index]}`);
            for (const user of users)
                if (!allowed.has(user))
                    blocked.add(user);
        }
        if (blocked.size) {
            const labels = await Promise.all([...blocked].map(async (uuid) => (await Editor.Message.request('asset-db', 'query-asset-info', uuid))?.url ?? uuid));
            throw new Error(`Creator 仍检测到无法迁移的原图引用：\n${labels.join('\n')}`);
        }
        progress(`${(0, messages_1.t)('convertCheckDatabase')} ${offset + batch.length}/${keys.length}`);
    }
}
async function deleteSources(sources, oldIds, stage, verify) {
    const backup = await (0, promises_1.mkdtemp)((0, node_path_1.join)(stage, 'convert-sources-'));
    const originals = sources.flatMap(source => [
        // Restore meta before the asset file so AssetDB can recover the original UUIDs.
        { path: source.metaPath, data: source.metaBytes },
        { path: source.path, data: source.data },
    ]);
    let deletionStarted = false;
    let preserveBackup = false;
    try {
        for (const [index, file] of originals.entries()) {
            if (!(await (0, files_1.readOptional)(file.path))?.equals(file.data))
                throw new Error(`源文件在转换期间发生变化：${file.path}`);
            await (0, promises_1.writeFile)((0, node_path_1.join)(backup, `${index}-${(0, node_path_1.basename)(file.path)}`), file.data);
        }
        await (0, promises_1.writeFile)((0, node_path_1.join)(backup, 'paths.json'), JSON.stringify(originals.map(file => file.path), null, 2));
        await verify();
        for (const source of sources) {
            if (!(await (0, files_1.readOptional)(source.path))?.equals(source.data) || !(await (0, files_1.readOptional)(source.metaPath))?.equals(source.metaBytes)) {
                throw new Error(`源文件在转换期间发生变化：${source.path}`);
            }
            deletionStarted = true;
            if (!await Editor.Message.request('asset-db', 'delete-asset', source.meta.uuid)
                || await (0, files_1.readOptional)(source.path) || await (0, files_1.readOptional)(source.metaPath)) {
                throw new Error(`Creator 未能删除源图和 meta：${source.path}`);
            }
        }
        for (const id of oldIds) {
            if (await Editor.Message.request('asset-db', 'query-asset-info', id)) {
                throw new Error(`Creator 仍在使用已删除的源资源：${id}`);
            }
        }
        await verify();
    }
    catch (error) {
        if (deletionStarted) {
            try {
                const missing = [];
                for (const file of originals) {
                    const current = await (0, files_1.readOptional)(file.path);
                    if (!current)
                        missing.push(file);
                    else if (!current.equals(file.data))
                        throw new Error(`原路径已被修改：${file.path}`);
                }
                await (0, files_1.commitFiles)(missing, stage);
                for (const source of [...sources].reverse()) {
                    await (0, assets_1.refresh)(source.path);
                    const restored = await (0, assets_1.getMeta)(source.path);
                    const restoredIds = new Set(Object.values(restored.subMetas ?? {}).map(asset => asset.uuid));
                    if (restored.uuid !== source.meta.uuid || Object.values(source.meta.subMetas ?? {}).some(asset => !restoredIds.has(asset.uuid))) {
                        throw new Error(`源图 UUID 恢复失败：${source.path}`);
                    }
                }
            }
            catch (restoreError) {
                preserveBackup = true;
                throw new files_1.FileRollbackError(`${error}\n原图恢复未完成，备份目录：${backup}\n${restoreError}`);
            }
        }
        throw error;
    }
    finally {
        if (!preserveBackup)
            await (0, promises_1.rm)(backup, { recursive: true, force: true }).catch(error => console.warn(error));
    }
}
async function discardTargets(written) {
    for (const [path, data] of written) {
        const current = await (0, files_1.readOptional)(path);
        if (current && !current.equals(data))
            throw new Error(`输出资源在转换期间发生变化：${path}`);
        const asset = await Editor.Message.request('asset-db', 'query-asset-info', path);
        if (asset && !await Editor.Message.request('asset-db', 'delete-asset', asset.uuid)) {
            throw new Error(`Creator 未能清理输出资源：${path}`);
        }
        // If import failed before registration, only the operation's newly created files exist here.
        for (const file of [path, `${path}.meta`]) {
            if (await (0, files_1.readOptional)(file))
                await (0, promises_1.unlink)(file);
        }
    }
}
async function migrateAssets({ root, bundle, sources, oldFrames, atlas, title, destination, count, progress, create }) {
    const oldIds = new Set(sources.flatMap(source => [source.meta.uuid, ...Object.values(source.meta.subMetas ?? {}).map(sub => sub.uuid)]));
    const sourceIds = new Map([...oldIds].flatMap(id => (0, reference_migration_1.uuidSpellings)(id).map(alias => [alias, id])));
    const ownMetas = new Set(sources.map(source => source.metaPath));
    const literals = new Set();
    for (const source of sources) {
        const assetPath = (0, node_path_1.relative)(root, source.path).split(node_path_1.sep).join('/');
        const bundlePath = (0, node_path_1.relative)(bundle, source.path).split(node_path_1.sep).join('/');
        const stem = (0, names_1.frameStem)(bundlePath);
        for (const literal of [`db://assets/${assetPath}`, `db://assets/${assetPath}/spriteFrame`, `db://assets/${assetPath}/texture`,
            `assets/${assetPath}`, `${stem}/spriteFrame`, `${stem}/texture`])
            literals.add(literal);
        if (bundle !== root || stem.includes('/'))
            literals.add(stem);
    }
    const scanInput = { root, sources: sourceIds, frames: oldFrames, ownMetas, pathLiterals: literals, atlas };
    const scanStarted = Date.now();
    progress((0, messages_1.t)('convertScanFiles'));
    const initial = await (0, reference_migration_1.findReferences)(scanInput, count => progress(`${(0, messages_1.t)('convertScanFiles')} · ${count}`));
    console.info(`[atlas-workbench] Initial reference scan: ${initial.read} files in ${Date.now() - scanStarted} ms`);
    const references = initial.files;
    const users = new Map();
    for (const file of references) {
        const asset = await (0, assets_1.query)(file.path);
        await (0, assets_1.projectAssetPath)(asset);
        users.set(asset.uuid, file);
    }
    await checkEditorScenes(users);
    progress((0, messages_1.t)('convertCheckDatabase'));
    await checkAssetUsers(oldIds, new Set([...oldIds, ...users.keys()]), progress);
    const listed = [...sources.map(source => (0, node_path_1.relative)(root, source.path)), ...references.map(file => (0, node_path_1.relative)(root, file.path))];
    const detail = [(0, node_path_1.relative)(root, destination), `PNG × ${count} · Prefab / Scene × ${references.length}`,
        ...listed.slice(0, 20), ...(listed.length > 20 ? [`… +${listed.length - 20}`] : [])].join('\n');
    progress((0, messages_1.t)('convertAwaitConfirmation'));
    if (!await (0, operations_1.confirm)(title, detail))
        return false;
    await checkEditorScenes(users);
    const stage = await (0, assets_1.stagingRoot)();
    const written = new Map();
    let migrationFailure;
    try {
        const replacements = await create(stage, written);
        if (replacements.size !== oldFrames.size || [...oldFrames].some(id => !replacements.has(id))
            || new Set(replacements.values()).size !== oldFrames.size || [...replacements.values()].some(id => oldIds.has(id))) {
            throw new Error('新资源的 SpriteFrame 映射不完整。');
        }
        progress((0, messages_1.t)('convertMigrateReferences'));
        const writes = references.map(file => (0, reference_migration_1.rewriteReferences)(file, sourceIds, replacements, atlas));
        await checkEditorScenes(users);
        await (0, files_1.commitFiles)(writes, stage, async () => {
            for (const [index, file] of writes.entries()) {
                await (0, assets_1.refresh)(file.path);
                progress(`${(0, messages_1.t)('convertMigrateReferences')} ${index + 1}/${writes.length}`);
            }
            for (const [uuid, file] of users) {
                const dependencies = await Editor.Message.request('asset-db', 'query-asset-dependencies', uuid);
                if (!Array.isArray(dependencies) || [...file.frames.keys()].some(id => !dependencies.includes(replacements.get(id)))) {
                    throw new Error(`Creator 未识别迁移后的图片引用：${file.path}`);
                }
            }
            const verifyWrites = async () => {
                for (const file of writes) {
                    if (!(await (0, files_1.readOptional)(file.path))?.equals(file.data))
                        throw new Error(`资源在迁移期间发生变化：${file.path}`);
                }
                await checkEditorScenes(users);
            };
            const recheckStarted = Date.now();
            progress((0, messages_1.t)('convertRecheckFiles'));
            const remaining = await (0, reference_migration_1.findReferences)({ ...scanInput, previous: initial.snapshot }, count => progress(`${(0, messages_1.t)('convertRecheckFiles')} · ${count}`));
            console.info(`[atlas-workbench] Reference recheck: ${remaining.read}/${remaining.visited} files read in ${Date.now() - recheckStarted} ms`);
            if (remaining.files.length)
                throw new Error(`仍存在原图引用：${remaining.files[0].path}`);
            progress((0, messages_1.t)('convertCheckDatabase'));
            await checkAssetUsers(oldIds, oldIds, progress);
            try {
                progress((0, messages_1.t)('convertDeleteSources'));
                await deleteSources(sources, oldIds, stage, verifyWrites);
            }
            catch (error) {
                // Keep migrated references live if restoring the original sources failed.
                if (!(error instanceof files_1.FileRollbackError))
                    throw error;
                migrationFailure = { cause: error };
            }
        });
    }
    catch (error) {
        migrationFailure = { cause: error };
    }
    if (migrationFailure) {
        progress((0, messages_1.t)('convertRestore'));
        const { cause } = migrationFailure;
        try {
            for (const file of references)
                await (0, assets_1.refresh)(file.path);
            if (!(cause instanceof files_1.FileRollbackError))
                await discardTargets(written);
        }
        catch (recoveryError) {
            throw new Error(`${cause}\nCreator 恢复资源失败：${recoveryError}`);
        }
        throw cause;
    }
    return true;
}
