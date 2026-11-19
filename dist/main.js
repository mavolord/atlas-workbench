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
let running = false;
let stopNativeDrop;
let createRequest = null;
let createRevision = 0;
function showCreationProgress(status) {
    Editor.Message.broadcast(messages_1.CONVERSION_PROGRESS, status);
}
async function run(operation) {
    if (running) {
        await Editor.Dialog.info((0, messages_1.t)('busy'));
        return false;
    }
    running = true;
    try {
        return await operation();
    }
    catch (error) {
        console.error('[atlas-workbench]', error);
        await Editor.Dialog.error((0, messages_1.t)('failed'), { detail: error instanceof Error ? error.message : String(error) });
        return false;
    }
    finally {
        running = false;
    }
}
exports.methods = {
    openDrag(uuid) {
        return run(async () => {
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
        return run(async () => (0, operations_1.exportPanelFrame)(uuid, await (0, drag_settings_1.exportDirectory)()));
    },
    addDropped(uuid, files) {
        return run(() => (0, operations_1.addDropped)(uuid, files));
    },
    splitFrame(uuid, folderUuid) {
        return run(() => (0, operations_1.splitFrame)(uuid, folderUuid));
    },
    openCreate(uuid, selection, convert = false) {
        return run(async () => {
            createRequest = { revision: ++createRevision, uuid, selection, convert, defaultName: await (0, operations_1.defaultAtlasName)(uuid, selection, convert) };
            const opened = await Editor.Panel.open(messages_1.CREATE_PANEL);
            if (opened)
                Editor.Message.broadcast(messages_1.CREATE_REQUEST_CHANGED, createRequest);
            else
                createRequest = null;
            return opened;
        });
    },
    getCreateRequest() { return createRequest; },
    createAtlas(name, uuid, selection) {
        return run(() => (0, operations_1.create)(name, uuid, selection, showCreationProgress));
    },
    convertAtlas(name, uuid, selection) {
        return run(() => (0, convert_atlas_1.convertAtlas)(name, uuid, selection, showCreationProgress));
    },
    convertToSprites(uuid) {
        return run(async () => {
            const converted = await (0, convert_sprites_1.convertToSprites)(uuid);
            if (converted)
                Editor.Task.addNotice({ title: (0, messages_1.t)('splitConvertDone'), type: 'success', timeout: 3500 });
            return converted;
        });
    },
    addImages(uuid) {
        return run(() => (0, operations_1.add)(uuid));
    },
    removeImages(uuid, selection) {
        return run(() => (0, operations_1.remove)(uuid, selection));
    },
    splitAtlas(uuid) {
        return run(() => (0, operations_1.split)(uuid));
    },
};
function load() {
    stopNativeDrop = (0, native_drop_1.enableNativeDrop)();
}
function unload() {
    createRequest = null;
    stopNativeDrop?.();
    stopNativeDrop = undefined;
}
