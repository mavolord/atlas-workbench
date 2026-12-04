"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.onAssetMenu = onAssetMenu;
const assets_1 = require("./editor/assets");
const messages_1 = require("./editor/messages");
function onAssetMenu(asset) {
    const label = (key) => `【${(0, messages_1.t)('description')}】${(0, messages_1.t)(key)}`;
    const selection = () => Editor.Selection.getSelected('asset');
    const editable = !asset.readonly && asset.url.startsWith('db://assets/');
    const selectedImages = selection();
    return [
        { label: label('create'), enabled: editable && (0, assets_1.isImage)(asset),
            click: () => Editor.Message.request(messages_1.EXTENSION, 'open-create', asset.uuid, selection()) },
        { label: label('add'), enabled: editable && (0, assets_1.isAtlas)(asset),
            click: () => Editor.Message.request(messages_1.EXTENSION, 'add-images', asset.uuid) },
        { label: label('remove'), enabled: editable && (0, assets_1.isAtlasFrame)(asset),
            click: () => Editor.Message.request(messages_1.EXTENSION, 'remove-images', asset.uuid, selection()) },
        { label: label('split'), enabled: editable && (0, assets_1.isAtlas)(asset),
            click: () => Editor.Message.request(messages_1.EXTENSION, 'split-atlas', asset.uuid) },
        { label: label('dragTitle'), visible: editable && ((0, assets_1.isAtlas)(asset) || (0, assets_1.isAtlasFrame)(asset)),
            click: () => (0, assets_1.isAtlas)(asset)
                ? Editor.Message.request(messages_1.EXTENSION, 'open-drag', asset.uuid)
                : Editor.Message.request(messages_1.EXTENSION, 'open-drag') },
        { label: label('convert'), visible: editable && (0, assets_1.isImage)(asset) && selectedImages.length > 1 && selectedImages.includes(asset.uuid),
            click: () => Editor.Message.request(messages_1.EXTENSION, 'open-create', asset.uuid, selection(), true) },
        { label: label('splitConvert'), visible: editable && (0, assets_1.isAtlas)(asset),
            click: () => Editor.Message.request(messages_1.EXTENSION, 'convert-to-sprites', asset.uuid) },
        { label: label('rename'), visible: editable && (0, assets_1.isAtlasFrame)(asset),
            click: () => Editor.Message.request(messages_1.EXTENSION, 'open-rename', asset.uuid) },
    ];
}
