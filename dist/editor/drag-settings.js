"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.rememberDragTarget = rememberDragTarget;
exports.dragSettings = dragSettings;
exports.exportDirectory = exportDirectory;
exports.chooseExportDirectory = chooseExportDirectory;
exports.setDroppedExportDirectory = setDroppedExportDirectory;
exports.resetExportDirectory = resetExportDirectory;
exports.requireExportDirectory = requireExportDirectory;
const promises_1 = require("node:fs/promises");
const node_path_1 = require("node:path");
const assets_1 = require("./assets");
const messages_1 = require("./messages");
const atlasKey = 'dragTargetUuid';
const directoryKey = 'dragExportDirectory';
let selectionUpdates = Promise.resolve();
async function resolveChoice(uuid) {
    const asset = await Editor.Message.request('asset-db', 'query-asset-info', uuid);
    if (!asset || !(0, assets_1.isAtlas)(asset))
        return null;
    // A saved resource can be removed from disk before AssetDB finishes updating.
    const path = await (0, assets_1.projectAssetPath)(asset).catch(() => null);
    return path ? { uuid, label: asset.url.slice('db://'.length) } : null;
}
function rememberDragTarget(uuids) {
    // Process selection events in order so an earlier AssetDB query cannot overwrite a newer choice.
    const update = selectionUpdates.then(async () => {
        for (const uuid of uuids) {
            const choice = await resolveChoice(uuid);
            if (!choice)
                continue;
            if (await Editor.Profile.getConfig(messages_1.EXTENSION, atlasKey, 'local') !== uuid) {
                await Editor.Profile.setConfig(messages_1.EXTENSION, atlasKey, uuid, 'local');
            }
            Editor.Message.broadcast(messages_1.DRAG_TARGET_CHANGED, choice);
            return choice;
        }
        return null;
    });
    selectionUpdates = update.catch(() => undefined);
    return update;
}
async function dragSettings() {
    await selectionUpdates;
    const [uuid, directory] = await Promise.all([
        Editor.Profile.getConfig(messages_1.EXTENSION, atlasKey, 'local'),
        exportDirectory(),
    ]);
    return { atlas: typeof uuid === 'string' && uuid ? await resolveChoice(uuid) : null, directory };
}
async function exportDirectory() {
    const path = await Editor.Profile.getConfig(messages_1.EXTENSION, directoryKey, 'local');
    return typeof path === 'string' && (0, node_path_1.isAbsolute)(path) ? path : '';
}
async function chooseExportDirectory() {
    const current = await exportDirectory();
    const start = current && await (0, promises_1.stat)(current).then(entry => entry.isDirectory(), () => false)
        ? current : Editor.Project.path;
    const result = await Editor.Dialog.select({ type: 'directory', path: start, title: (0, messages_1.t)('dropChooseDirectory') });
    if (result.canceled || !result.filePaths.length)
        return null;
    return saveExportDirectory(result.filePaths[0]);
}
async function setDroppedExportDirectory(paths, ids) {
    if ((paths.length || ids.length) !== 1)
        throw new Error((0, messages_1.t)('dropOneDirectoryItem'));
    let path = paths[0];
    if (!path) {
        const asset = await Editor.Message.request('asset-db', 'query-asset-info', ids[0]);
        if (!asset || asset.uuid.includes('@'))
            throw new Error((0, messages_1.t)('dropOneDirectoryItem'));
        path = await (0, assets_1.projectAssetPath)(asset, true);
    }
    const entry = (0, node_path_1.isAbsolute)(path) ? await (0, promises_1.stat)(path).catch(() => null) : null;
    if (entry?.isDirectory())
        return saveExportDirectory(path);
    if (entry?.isFile())
        return saveExportDirectory((0, node_path_1.dirname)(path));
    throw new Error(`${(0, messages_1.t)('dropInvalidDirectory')}\n${path}`);
}
async function saveExportDirectory(path) {
    const directory = await requireExportDirectory(path);
    await Editor.Profile.setConfig(messages_1.EXTENSION, directoryKey, directory, 'local');
    return directory;
}
function resetExportDirectory() {
    return Editor.Profile.setConfig(messages_1.EXTENSION, directoryKey, '', 'local');
}
async function requireExportDirectory(path) {
    const directory = (0, node_path_1.isAbsolute)(path) && await (0, promises_1.realpath)(path).catch(() => '');
    if (!directory || !await (0, promises_1.stat)(directory).then(entry => entry.isDirectory(), () => false)) {
        throw new Error(`${(0, messages_1.t)('dropInvalidDirectory')}\n${path}`);
    }
    return directory;
}
