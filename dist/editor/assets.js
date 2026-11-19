"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.isImage = isImage;
exports.isAtlas = isAtlas;
exports.owner = owner;
exports.isAtlasFrame = isAtlasFrame;
exports.query = query;
exports.projectAssetPath = projectAssetPath;
exports.stagingRoot = stagingRoot;
exports.refresh = refresh;
exports.getMeta = getMeta;
exports.checkImported = checkImported;
const promises_1 = require("node:fs/promises");
const node_path_1 = require("node:path");
const names_1 = require("../atlas/names");
function isImage(asset) {
    return asset.importer === 'image' && /\.png$/i.test(asset.file ?? '') && !asset.url.includes('.plist/');
}
function isAtlas(asset) {
    return asset.importer === 'sprite-atlas' && /\.plist$/i.test(asset.file ?? '');
}
function owner(uuid) {
    return uuid.split('@', 1)[0];
}
function isAtlasFrame(asset) {
    return asset.importer === 'sprite-frame' && asset.url.includes('.plist/') && owner(asset.uuid) !== asset.uuid;
}
async function query(uuid) {
    const asset = await Editor.Message.request('asset-db', 'query-asset-info', uuid);
    if (!asset)
        throw new Error(`资源已不存在：${uuid}`);
    return asset;
}
async function projectAssetPath(asset, allowRoot = false) {
    const isRoot = allowRoot && asset.isDirectory && asset.url === 'db://assets';
    if (asset.readonly || (!isRoot && !asset.url.startsWith('db://assets/')) || !(0, node_path_1.isAbsolute)(asset.file)) {
        throw new Error(`资源不可写：${asset.url}`);
    }
    const root = await (0, promises_1.realpath)((0, node_path_1.join)(Editor.Project.path, 'assets'));
    const file = await (0, promises_1.realpath)(asset.file);
    const local = (0, node_path_1.relative)(root, file);
    if ((!local && !isRoot) || local === '..' || local.startsWith(`..${node_path_1.sep}`) || (0, node_path_1.isAbsolute)(local)) {
        throw new Error(`资源不在项目 assets 目录：${asset.url}`);
    }
    return (0, node_path_1.resolve)(file);
}
async function stagingRoot() {
    // Keep staging on the project's volume without exposing incomplete files to AssetDB.
    const root = (0, node_path_1.join)(Editor.Project.path, 'temp', 'atlas-workbench');
    await (0, promises_1.mkdir)(root, { recursive: true });
    return root;
}
async function refresh(path) {
    await Editor.Message.request('asset-db', 'refresh-asset', path);
}
async function getMeta(id) {
    const meta = await Editor.Message.request('asset-db', 'query-asset-meta', id);
    if (!meta?.uuid)
        throw new Error(`Creator 没有导入资源：${id}`);
    return meta;
}
function checkImported(meta, sprites, before) {
    const prev = new Map(Object.values(before?.subMetas ?? {}).map(frame => [frame.name, frame]));
    const imported = new Map(Object.values(meta.subMetas ?? {})
        .filter(frame => frame.importer === 'sprite-frame').map(frame => [frame.name, frame]));
    if ((before && meta.uuid !== before.uuid) || imported.size !== sprites.length) {
        throw new Error('Creator 导入后的图集 UUID 或子图数量不符。');
    }
    for (const sprite of sprites) {
        const name = (0, names_1.frameStem)(sprite.name);
        const frame = imported.get(name);
        const old = prev.get(name);
        if (!frame || (old && frame.uuid !== old.uuid))
            throw new Error(`Creator 导入后的子图标识不符：${name}`);
        const users = frame.userData;
        const { sourceWidth, sourceHeight, left, top, pixels } = sprite;
        if (users.rawWidth !== sourceWidth || users.rawHeight !== sourceHeight
            || users.width !== pixels.width || users.height !== pixels.height
            || users.offsetX !== left - (sourceWidth - pixels.width) / 2
            || users.offsetY !== (sourceHeight - pixels.height) / 2 - top) {
            throw new Error(`Creator 导入后的子图尺寸或裁切偏移不符：${name}`);
        }
        for (const key of ['borderLeft', 'borderRight', 'borderTop', 'borderBottom', 'pivotX', 'pivotY', 'pixelsToUnit']) {
            if (old?.userData[key] !== undefined && frame.userData[key] !== old.userData[key]) {
                throw new Error(`Creator 导入后子图的 ${key} 发生变化：${name}`);
            }
        }
    }
}
