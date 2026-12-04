"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.methods = void 0;
exports.load = load;
exports.unload = unload;
const operations_1 = require("./editor/operations");
const messages_1 = require("./editor/messages");
const drag_settings_1 = require("./editor/drag-settings");
const native_drop_1 = require("./editor/native-drop");
const convert_atlas_1 = require("./editor/convert-atlas");
const convert_sprites_1 = require("./editor/convert-sprites");
const rename_frame_1 = require("./editor/rename-frame");
const messages_2 = require("./editor/messages");
let activeOperation;
let operationGeneration = 0;
let operationTail = Promise.resolve();
const pendingOperations = new Map();
let busyNotice;
let stopNativeDrop;
let createRequest = null;
let createRevision = 0;
let renameRequest = null;
let renameRevision = 0;
function showCreationProgress(status) {
    if (activeOperation)
        activeOperation.phase = status;
    Editor.Message.broadcast(messages_1.CONVERSION_PROGRESS, status);
}
async function reportFailure(error) {
    console.error('[atlas-workbench]', error);
    await Editor.Dialog.error((0, messages_1.t)('failed'), { detail: error instanceof Error ? error.message : String(error) });
    return false;
}
function openPanel(operation) {
    return Promise.resolve().then(operation).catch(reportFailure);
}
function run(label, params, operation, queue = false) {
    const key = JSON.stringify([label, params]);
    const pending = pendingOperations.get(key);
    if (pending)
        return pending;
    if (pendingOperations.size && !queue) {
        if (!busyNotice) {
            const current = activeOperation;
            const detail = current
                ? [(0, messages_1.t)(current.label), current.phase, `${(0, messages_1.t)('busyElapsed')} ${Math.floor((Date.now() - current.started) / 1000)} s`].filter(Boolean).join('\n')
                : (0, messages_1.t)('addQueued');
            busyNotice = Editor.Dialog.info((0, messages_1.t)('busy'), { detail }).finally(() => { busyNotice = undefined; });
        }
        return busyNotice.then(() => false);
    }
    const task = { key, label, started: 0 };
    const generation = operationGeneration;
    if (pendingOperations.size)
        console.info('[atlas-workbench]', (0, messages_1.t)('addQueued'), { pending: pendingOperations.size });
    const executing = operationTail.then(async () => {
        if (generation !== operationGeneration)
            return false;
        task.started = Date.now();
        activeOperation = task;
        console.info('[atlas-workbench] Operation started', { operation: label, params });
        return operation();
    }).finally(() => {
        if (activeOperation === task)
            activeOperation = undefined;
        pendingOperations.delete(key);
        if (task.started)
            console.info('[atlas-workbench] Operation finished', { operation: label, elapsedMs: Date.now() - task.started });
    });
    // The resource lock ends with the operation, before any error dialog awaits user input.
    operationTail = executing.catch(() => undefined);
    const result = executing.catch(reportFailure);
    pendingOperations.set(key, result);
    return result;
}
exports.methods = {
    openDrag(uuid) {
        return openPanel(async () => {
            await (0, drag_settings_1.rememberDragTarget)(typeof uuid === 'string' && uuid ? [uuid] : [...Editor.Selection.getSelected('asset')].reverse());
            return Editor.Panel.open(messages_1.DRAG_PANEL);
        });
    },
    getDragSettings: drag_settings_1.dragSettings,
    onAssetSelected(type, selection) {
        if (type !== 'asset' || !selection?.length)
            return;
        const uuids = Array.isArray(selection) ? [...selection].reverse() : [selection];
        return (0, drag_settings_1.rememberDragTarget)(uuids).catch(error => console.error('[atlas-workbench]', error));
    },
    setDragTarget(uuid) {
        return (0, drag_settings_1.rememberDragTarget)([uuid]);
    },
    chooseExportDirectory: drag_settings_1.chooseExportDirectory,
    setDroppedExportDirectory: drag_settings_1.setDroppedExportDirectory,
    resetExportDirectory: drag_settings_1.resetExportDirectory,
    exportPanelFrame(uuid) {
        return run('dropExport', [uuid], async () => (0, operations_1.exportPanelFrame)(uuid, await (0, drag_settings_1.exportDirectory)()));
    },
    addDropped(uuid, files) {
        return run('add', [uuid, files], () => (0, operations_1.addDropped)(uuid, files), true);
    },
    splitFrame(uuid, folderUuid) {
        return run('split', [uuid, folderUuid], () => (0, operations_1.splitFrame)(uuid, folderUuid));
    },
    openCreate(uuid, selection, convert = false) {
        return openPanel(async () => {
            const revision = ++createRevision;
            const defaultName = await (0, operations_1.defaultAtlasName)(uuid, selection, convert);
            if (revision !== createRevision)
                return false;
            const request = { revision, uuid, selection, convert, defaultName };
            createRequest = request;
            const opened = await Editor.Panel.open(messages_1.CREATE_PANEL);
            if (createRequest !== request)
                return opened;
            if (opened)
                Editor.Message.broadcast(messages_1.CREATE_REQUEST_CHANGED, request);
            else
                createRequest = null;
            return opened;
        });
    },
    getCreateRequest() { return createRequest; },
    openRename(uuid) {
        return openPanel(async () => {
            const revision = ++renameRevision;
            const request = await (0, rename_frame_1.readRenameRequest)(uuid);
            if (revision !== renameRevision)
                return false;
            renameRequest = request;
            const opened = await Editor.Panel.open(messages_1.RENAME_PANEL);
            if (renameRequest === request && opened)
                Editor.Message.broadcast(messages_1.RENAME_REQUEST_CHANGED, request);
            return opened;
        });
    },
    getRenameRequest() { return renameRequest; },
    renameFrame(uuid, name, expectedName) {
        return run('rename', [uuid, name, expectedName], () => (0, rename_frame_1.renameFrame)(uuid, name, expectedName, status => {
            if (activeOperation)
                activeOperation.phase = status;
            Editor.Message.broadcast(messages_2.RENAME_PROGRESS, status);
        }));
    },
    createAtlas(name, uuid, selection) {
        return run('create', [name, uuid, selection], () => (0, operations_1.create)(name, uuid, selection, showCreationProgress));
    },
    convertAtlas(name, uuid, selection) {
        return run('convert', [name, uuid, selection], () => (0, convert_atlas_1.convertAtlas)(name, uuid, selection, showCreationProgress));
    },
    convertToSprites(uuid) {
        return run('splitConvert', [uuid], async () => {
            const converted = await (0, convert_sprites_1.convertToSprites)(uuid);
            if (converted)
                Editor.Task.addNotice({ title: (0, messages_1.t)('splitConvertDone'), type: 'success', timeout: 3500 });
            return converted;
        });
    },
    addImages(uuid) {
        return run('add', [uuid], () => (0, operations_1.add)(uuid), true);
    },
    removeImages(uuid, selection) {
        return run('remove', [uuid, selection], () => (0, operations_1.remove)(uuid, selection));
    },
    splitAtlas(uuid) {
        return run('split', [uuid], () => (0, operations_1.split)(uuid));
    },
};
function load() {
    stopNativeDrop = (0, native_drop_1.enableNativeDrop)();
}
function unload() {
    operationGeneration++;
    createRequest = null;
    renameRequest = null;
    renameRevision++;
    stopNativeDrop?.();
    stopNativeDrop = undefined;
}
