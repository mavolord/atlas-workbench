import { commitFiles, readOptional } from '../atlas/files';
import { checkAssetUsers, checkEditorScenes } from './asset-conversion';
import { owner, projectAssetPath, query, refresh } from './assets';
import { t } from './messages';
import { readReferenceFile, rewriteReferences, uuidSpellings } from './reference-migration';
import type { ReferenceFile } from './reference-migration';

/** Prepare only the affected SpriteFrame's references; keep the atlas pointer intact. */
export async function prepareFrameReferences(uuid: string, progress: (status: string) => void) {
    const sources = new Map(uuidSpellings(uuid).map(alias => [alias, uuid]));
    const frames = new Set([uuid]);
    const ownIds = new Set([uuid, owner(uuid)]);
    progress(t('convertCheckDatabase'));
    const started = performance.now();
    const reported = await Editor.Message.request('asset-db', 'query-asset-users', uuid, 'all');
    if (!Array.isArray(reported) || reported.some(id => typeof id !== 'string')) throw new Error('无法查询 Creator 的子图使用者。');
    const ids = [...new Set(reported)].filter(id => !ownIds.has(id));
    const queried = performance.now();
    const users = new Map<string, ReferenceFile>();
    // Bound parallel disk reads; even large projects only read reported direct users.
    for (let offset = 0; offset < ids.length; offset += 6) {
        const batch = await Promise.all(ids.slice(offset, offset + 6).map(async id => {
            const asset = await query(id);
            const path = await projectAssetPath(asset);
            return [asset.uuid, await readReferenceFile(path, sources, frames)] as const;
        }));
        for (const [id, file] of batch) users.set(id, file);
        progress(`${t('renameReadUsers')} ${Math.min(offset + 6, ids.length)}/${ids.length}`);
    }
    console.info('[atlas-workbench] 查找子图引用耗时', { users: users.size, queryMs: Math.round(queried - started), readMs: Math.round(performance.now() - queried) });
    await checkEditorScenes(users);
    await checkAssetUsers(frames, new Set([...ownIds, ...users.keys()]), progress);
    return {
        async apply(newUuid: string, stage: string): Promise<void> {
            if (newUuid === uuid) return;
            await checkEditorScenes(users);
            // Catch users added while the atlas was importing, before changing references.
            await checkAssetUsers(frames, new Set([...ownIds, ...users.keys()]), progress);
            progress(t('convertMigrateReferences'));
            const replacements = new Map([[uuid, newUuid]]);
            const writes = [...users.values()].map(file => rewriteReferences(file, sources, replacements));
            await commitFiles(writes, stage, async () => {
                for (const file of writes) await refresh(file.path);
                for (const [id, file] of users) {
                    const dependencies = await Editor.Message.request('asset-db', 'query-asset-dependencies', id);
                    if (!Array.isArray(dependencies) || !dependencies.includes(newUuid) || dependencies.includes(uuid)) {
                        throw new Error(`Creator 未识别重命名后的图片引用：${file.path}`);
                    }
                }
                // Reuse AssetDB's current index; do not walk/stat every file again.
                await checkAssetUsers(frames, ownIds, progress);
                await checkEditorScenes(users);
                for (const file of writes) {
                    if (!(await readOptional(file.path))?.equals(file.data)) throw new Error(`资源在迁移期间发生变化：${file.path}`);
                }
            });
        },
        // Call after restoring the atlas, so AssetDB resolves the original UUID again.
        async refreshRestored(): Promise<void> {
            for (const file of users.values()) await refresh(file.path);
        },
    };
}
