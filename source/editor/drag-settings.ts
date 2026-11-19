import { realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute } from 'node:path';
import { isAtlas, projectAssetPath } from './assets';
import { DRAG_TARGET_CHANGED, EXTENSION, t } from './messages';
import type { AtlasChoice } from './messages';

const atlasKey = 'dragTargetUuid';
const directoryKey = 'dragExportDirectory';
let selectionUpdates: Promise<unknown> = Promise.resolve();

async function resolveChoice(uuid: string): Promise<AtlasChoice | null> {
    const asset = await Editor.Message.request('asset-db', 'query-asset-info', uuid);
    if (!asset || !isAtlas(asset)) return null;
    // A saved resource can be removed from disk before AssetDB finishes updating.
    const path = await projectAssetPath(asset).catch(() => null);
    return path ? { uuid, label: asset.url.slice('db://'.length) } : null;
}

export function rememberDragTarget(uuids: readonly string[]): Promise<AtlasChoice | null> {
    // Process selection events in order so an earlier AssetDB query cannot overwrite a newer choice.
    const update = selectionUpdates.then(async () => {
        for (const uuid of uuids) {
            const choice = await resolveChoice(uuid);
            if (!choice) continue;
            if (await Editor.Profile.getConfig(EXTENSION, atlasKey, 'local') !== uuid) {
                await Editor.Profile.setConfig(EXTENSION, atlasKey, uuid, 'local');
            }
            Editor.Message.broadcast(DRAG_TARGET_CHANGED, choice);
            return choice;
        }
        return null;
    });
    selectionUpdates = update.catch(() => undefined);
    return update;
}

export async function dragSettings(): Promise<{ atlas: AtlasChoice | null; directory: string }> {
    await selectionUpdates;
    const [uuid, directory] = await Promise.all([
        Editor.Profile.getConfig(EXTENSION, atlasKey, 'local'),
        exportDirectory(),
    ]);
    return { atlas: typeof uuid === 'string' && uuid ? await resolveChoice(uuid) : null, directory };
}

export async function exportDirectory(): Promise<string> {
    const path = await Editor.Profile.getConfig(EXTENSION, directoryKey, 'local');
    return typeof path === 'string' && isAbsolute(path) ? path : '';
}

export async function chooseExportDirectory(): Promise<string | null> {
    const current = await exportDirectory();
    const start = current && await stat(current).then(entry => entry.isDirectory(), () => false)
        ? current : Editor.Project.path;
    const result = await Editor.Dialog.select({ type: 'directory', path: start, title: t('dropChooseDirectory') });
    if (result.canceled || !result.filePaths.length) return null;
    return saveExportDirectory(result.filePaths[0]);
}

export async function setDroppedExportDirectory(paths: string[], ids: string[]): Promise<string> {
    if ((paths.length || ids.length) !== 1) throw new Error(t('dropOneDirectoryItem'));
    let path = paths[0];
    if (!path) {
        const asset = await Editor.Message.request('asset-db', 'query-asset-info', ids[0]);
        if (!asset || asset.uuid.includes('@')) throw new Error(t('dropOneDirectoryItem'));
        path = await projectAssetPath(asset, true);
    }
    const entry = isAbsolute(path) ? await stat(path).catch(() => null) : null;
    if (entry?.isDirectory()) return saveExportDirectory(path);
    if (entry?.isFile()) return saveExportDirectory(dirname(path));
    throw new Error(`${t('dropInvalidDirectory')}\n${path}`);
}

async function saveExportDirectory(path: string): Promise<string> {
    const directory = await requireExportDirectory(path);
    await Editor.Profile.setConfig(EXTENSION, directoryKey, directory, 'local');
    return directory;
}

export function resetExportDirectory(): Promise<void> {
    return Editor.Profile.setConfig(EXTENSION, directoryKey, '', 'local');
}

export async function requireExportDirectory(path: string): Promise<string> {
    const directory = isAbsolute(path) && await realpath(path).catch(() => '');
    if (!directory || !await stat(directory).then(entry => entry.isDirectory(), () => false)) {
        throw new Error(`${t('dropInvalidDirectory')}\n${path}`);
    }
    return directory;
}
