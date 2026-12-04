"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.prepareFrameReferences = prepareFrameReferences;
const files_1 = require("../atlas/files");
const asset_conversion_1 = require("./asset-conversion");
const assets_1 = require("./assets");
const messages_1 = require("./messages");
const reference_migration_1 = require("./reference-migration");
/** Prepare only the affected SpriteFrame's references; keep the atlas pointer intact. */
async function prepareFrameReferences(uuid, progress) {
    const sources = new Map((0, reference_migration_1.uuidSpellings)(uuid).map(alias => [alias, uuid]));
    const frames = new Set([uuid]);
    const ownIds = new Set([uuid, (0, assets_1.owner)(uuid)]);
    progress((0, messages_1.t)('convertCheckDatabase'));
    const started = performance.now();
    const reported = await Editor.Message.request('asset-db', 'query-asset-users', uuid, 'all');
    if (!Array.isArray(reported) || reported.some(id => typeof id !== 'string'))
        throw new Error('无法查询 Creator 的子图使用者。');
    const ids = [...new Set(reported)].filter(id => !ownIds.has(id));
    const queried = performance.now();
    const users = new Map();
    // Bound parallel disk reads; even large projects only read reported direct users.
    for (let offset = 0; offset < ids.length; offset += 6) {
        const batch = await Promise.all(ids.slice(offset, offset + 6).map(async (id) => {
            const asset = await (0, assets_1.query)(id);
            const path = await (0, assets_1.projectAssetPath)(asset);
            return [asset.uuid, await (0, reference_migration_1.readReferenceFile)(path, sources, frames)];
        }));
        for (const [id, file] of batch)
            users.set(id, file);
        progress(`${(0, messages_1.t)('renameReadUsers')} ${Math.min(offset + 6, ids.length)}/${ids.length}`);
    }
    console.info('[atlas-workbench] 查找子图引用耗时', { users: users.size, queryMs: Math.round(queried - started), readMs: Math.round(performance.now() - queried) });
    await (0, asset_conversion_1.checkEditorScenes)(users);
    await (0, asset_conversion_1.checkAssetUsers)(frames, new Set([...ownIds, ...users.keys()]), progress);
    return {
        async apply(newUuid, stage) {
            if (newUuid === uuid)
                return;
            await (0, asset_conversion_1.checkEditorScenes)(users);
            // Catch users added while the atlas was importing, before changing references.
            await (0, asset_conversion_1.checkAssetUsers)(frames, new Set([...ownIds, ...users.keys()]), progress);
            progress((0, messages_1.t)('convertMigrateReferences'));
            const replacements = new Map([[uuid, newUuid]]);
            const writes = [...users.values()].map(file => (0, reference_migration_1.rewriteReferences)(file, sources, replacements));
            await (0, files_1.commitFiles)(writes, stage, async () => {
                for (const file of writes)
                    await (0, assets_1.refresh)(file.path);
                for (const [id, file] of users) {
                    const dependencies = await Editor.Message.request('asset-db', 'query-asset-dependencies', id);
                    if (!Array.isArray(dependencies) || !dependencies.includes(newUuid) || dependencies.includes(uuid)) {
                        throw new Error(`Creator 未识别重命名后的图片引用：${file.path}`);
                    }
                }
                // Reuse AssetDB's current index; do not walk/stat every file again.
                await (0, asset_conversion_1.checkAssetUsers)(frames, ownIds, progress);
                await (0, asset_conversion_1.checkEditorScenes)(users);
                for (const file of writes) {
                    if (!(await (0, files_1.readOptional)(file.path))?.equals(file.data))
                        throw new Error(`资源在迁移期间发生变化：${file.path}`);
                }
            });
        },
        // Call after restoring the atlas, so AssetDB resolves the original UUID again.
        async refreshRestored() {
            for (const file of users.values())
                await (0, assets_1.refresh)(file.path);
        },
    };
}
