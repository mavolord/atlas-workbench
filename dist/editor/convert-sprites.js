"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.convertToSprites = convertToSprites;
const promises_1 = require("node:fs/promises");
const node_path_1 = require("node:path");
const codec_1 = require("../atlas/codec");
const files_1 = require("../atlas/files");
const names_1 = require("../atlas/names");
const packing_1 = require("../atlas/packing");
const asset_conversion_1 = require("./asset-conversion");
const assets_1 = require("./assets");
const messages_1 = require("./messages");
const operations_1 = require("./operations");
async function snapshot(path, data, uuid) {
    const metaPath = `${path}.meta`;
    const metaBytes = await (0, files_1.readOptional)(metaPath);
    if (!metaBytes)
        throw new Error(`找不到图集资源的 meta：${path}`);
    const meta = JSON.parse(metaBytes.toString('utf8'));
    if (meta.uuid !== uuid)
        throw new Error(`Creator 的资源 UUID 与磁盘上的 meta 不符：${path}`);
    return { path, data, meta, metaPath, metaBytes };
}
async function checkCompanionTexture(plist, png) {
    const dir = (0, node_path_1.dirname)(plist);
    for (const entry of await (0, promises_1.readdir)(dir, { withFileTypes: true })) {
        if (!entry.isFile() || !/\.plist$/i.test(entry.name) || entry.name === (0, node_path_1.basename)(plist))
            continue;
        const path = (0, node_path_1.join)(dir, entry.name);
        const data = await (0, files_1.readOptional)(path);
        if (!data)
            continue;
        const description = await (0, codec_1.readDescription)(data).catch(() => null);
        if (description && (0, names_1.nameKey)(description.textureName) === (0, names_1.nameKey)((0, node_path_1.basename)(png))) {
            throw new Error(`不能删除共享图集贴图，另一个图集正在使用它：${path}`);
        }
    }
}
async function checkDestination(directory, paths) {
    const dir = await (0, promises_1.lstat)(directory).catch(error => {
        if (error.code === 'ENOENT')
            return null;
        throw error;
    });
    if (!dir) {
        if (await (0, files_1.readOptional)(`${directory}.meta`))
            throw new Error(`输出目录已存在孤立的 meta：${directory}`);
        return;
    }
    if (!dir.isDirectory() || dir.isSymbolicLink())
        throw new Error(`输出位置不是普通文件夹：${directory}`);
    const existing = new Set((await (0, promises_1.readdir)(directory)).map(names_1.nameKey));
    for (const path of paths) {
        const key = (0, names_1.nameKey)((0, node_path_1.basename)(path));
        if (existing.has(key) || existing.has(`${key}.meta`))
            throw new Error(`输出已存在同名 PNG 或 meta：${path}`);
    }
}
function onlyFrame(meta) {
    const frames = Object.values(meta.subMetas ?? {}).filter(frame => frame.importer === 'sprite-frame');
    return frames.length === 1 ? frames[0] : undefined;
}
async function saveMeta(meta, path) {
    if (!await Editor.Message.request('asset-db', 'save-asset-meta', meta.uuid, JSON.stringify(meta))) {
        throw new Error(`Creator 无法保存散图设置：${path}`);
    }
    return (0, assets_1.getMeta)(path);
}
async function importSprite(path, sprite, original) {
    await (0, assets_1.refresh)(path);
    let meta = await (0, assets_1.getMeta)(path);
    if (meta.importer !== 'image')
        throw new Error(`Creator 没有把输出导入为 PNG 资源：${path}`);
    if (!onlyFrame(meta)) {
        meta.userData.type = 'sprite-frame';
        meta = await saveMeta(meta, path);
    }
    const frame = onlyFrame(meta);
    if (!frame)
        throw new Error(`Creator 没有生成对应的 SpriteFrame：${path}`);
    const { sourceWidth, sourceHeight, left, top, pixels } = sprite;
    const geometry = { rawWidth: sourceWidth, rawHeight: sourceHeight, width: pixels.width, height: pixels.height,
        offsetX: left - (sourceWidth - pixels.width) / 2, offsetY: (sourceHeight - pixels.height) / 2 - top };
    const settings = {};
    if (Object.entries(geometry).some(([key, value]) => frame.userData[key] !== value)) {
        // Keep the atlas trim even if the standalone importer would trim this PNG differently.
        Object.assign(settings, geometry, { trimType: 'custom', trimX: left, trimY: top });
    }
    for (const key of asset_conversion_1.spriteSettings) {
        if (original.userData[key] !== undefined && original.userData[key] !== frame.userData[key]) {
            settings[key] = original.userData[key];
        }
    }
    if (Object.keys(settings).length) {
        Object.assign(frame.userData, settings);
        meta = await saveMeta(meta, path);
    }
    const restored = onlyFrame(meta);
    if (!restored || restored.uuid !== frame.uuid || (0, assets_1.owner)(restored.uuid) !== meta.uuid
        || (await (0, assets_1.query)(restored.uuid)).importer !== 'sprite-frame') {
        throw new Error(`散图 SpriteFrame 标识校验失败：${path}`);
    }
    const values = { ...Object.fromEntries(asset_conversion_1.spriteSettings.map(key => [key, original.userData[key]])), ...geometry };
    for (const [key, value] of Object.entries(values)) {
        if (value !== undefined && restored.userData[key] !== value) {
            throw new Error(`散图设置校验失败：${path}\n${key}：预期 ${value}，实际 ${restored.userData[key]}`);
        }
    }
    return restored.uuid;
}
async function convertToSprites(uuid, progress = () => { }) {
    progress((0, messages_1.t)('splitConvertRead'));
    const root = await (0, promises_1.realpath)((0, node_path_1.join)(Editor.Project.path, 'assets'));
    const plist = await (0, operations_1.target)(uuid);
    const old = await (0, files_1.readAtlas)(plist);
    const texture = await (0, assets_1.query)(old.pngPath);
    if (!(0, assets_1.isImage)(texture) || await (0, assets_1.projectAssetPath)(texture) !== old.pngPath) {
        throw new Error(`图集贴图必须是项目内可写的 PNG：${old.pngPath}`);
    }
    const [atlas, png] = await Promise.all([snapshot(plist, old.plist, uuid), snapshot(old.pngPath, old.png, texture.uuid)]);
    (0, assets_1.checkImported)(atlas.meta, old.sprites);
    const frames = new Map(Object.values(atlas.meta.subMetas).filter(frame => frame.importer === 'sprite-frame').map(frame => [frame.name, frame]));
    if ([...frames.values()].some(frame => (frame.userData.meshType ?? 0) !== 0)) {
        throw new Error('图集含有自定义网格子图，无法无损转换为独立 PNG。');
    }
    const dir = (0, node_path_1.join)((0, node_path_1.dirname)(plist), (0, names_1.fileName)((0, names_1.frameStem)((0, node_path_1.basename)(plist))));
    const outputs = old.sprites.map(sprite => (0, node_path_1.join)(dir, `${(0, names_1.fileName)((0, names_1.frameStem)(sprite.name))}.png`));
    if (new Set(outputs.map(names_1.nameKey)).size !== outputs.length)
        throw new Error('图集含有同名子图。');
    await checkDestination(dir, outputs);
    await checkCompanionTexture(plist, old.pngPath);
    const bundle = await (0, asset_conversion_1.bundleDirectory)(root, plist);
    const outputBundle = await (0, asset_conversion_1.bundleDirectory)(root, outputs[0]);
    if (outputBundle !== bundle)
        throw new Error(`散图输出目录属于不同的 Asset Bundle：${dir}`);
    return (0, asset_conversion_1.migrateAssets)({
        root, bundle, sources: [atlas, png], oldFrames: new Set([...frames.values()].map(frame => frame.uuid)), atlas: uuid,
        title: (0, messages_1.t)('splitConvertTitle'), destination: dir, count: outputs.length, progress,
        async create(stage, written) {
            await checkDestination(dir, outputs);
            progress((0, messages_1.t)('splitConvertWrite'));
            const images = packing_1.inCreator ? await (0, packing_1.runImageJob)({ kind: 'restore', sprites: old.sprites }) : old.sprites.map(codec_1.restoreSprite);
            await (0, promises_1.mkdir)(dir, { recursive: true });
            await checkDestination(dir, outputs);
            const writes = outputs.map((path, index) => ({ path, data: images[index] }));
            await (0, files_1.commitFiles)(writes, stage);
            for (const file of writes)
                written.set(file.path, file.data);
            const replacements = new Map();
            for (const [index, sprite] of old.sprites.entries()) {
                progress(`${(0, messages_1.t)('splitConvertImport')} ${index + 1}/${outputs.length}`);
                const from = frames.get((0, names_1.frameStem)(sprite.name));
                replacements.set(from.uuid, await importSprite(outputs[index], sprite, from));
            }
            return replacements;
        },
    });
}
