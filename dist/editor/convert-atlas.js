"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.convertAtlas = convertAtlas;
const promises_1 = require("node:fs/promises");
const node_path_1 = require("node:path");
const promises_2 = require("node:timers/promises");
const codec_1 = require("../atlas/codec");
const files_1 = require("../atlas/files");
const names_1 = require("../atlas/names");
const packing_1 = require("../atlas/packing");
const assets_1 = require("./assets");
const messages_1 = require("./messages");
const asset_conversion_1 = require("./asset-conversion");
async function readSource(uuid) {
    const asset = await (0, assets_1.query)(uuid);
    if (!(0, assets_1.isImage)(asset))
        throw new Error(`请只选择 PNG 散图：${asset.url}`);
    const path = await (0, assets_1.projectAssetPath)(asset);
    const metaPath = `${path}.meta`;
    const [png, metaBytes] = await Promise.all([(0, files_1.readOptional)(path), (0, files_1.readOptional)(metaPath)]);
    if (!png || !metaBytes)
        throw new Error(`找不到源图或 meta：${path}`);
    const meta = JSON.parse(metaBytes.toString('utf8'));
    const frames = Object.values(meta.subMetas ?? {}).filter(item => item.importer === 'sprite-frame');
    if (meta.uuid !== uuid || frames.length !== 1 || !frames[0].uuid) {
        throw new Error(`源图必须已导入为单个 SpriteFrame：${path}`);
    }
    return { path, metaPath, png, metaBytes, meta, frame: frames[0] };
}
function checkSourceGeometry(source, sprite) {
    const settings = source.frame.userData;
    const geometry = {
        rawWidth: sprite.sourceWidth, rawHeight: sprite.sourceHeight, width: sprite.pixels.width, height: sprite.pixels.height,
        offsetX: sprite.left - (sprite.sourceWidth - sprite.pixels.width) / 2,
        offsetY: (sprite.sourceHeight - sprite.pixels.height) / 2 - sprite.top,
    };
    if ((settings.meshType ?? 0) !== 0 || Object.entries(geometry).some(([key, value]) => settings[key] !== undefined && settings[key] !== value)) {
        throw new Error(`无法原样保留源图的裁切或网格设置：${source.path}`);
    }
    return { ...source, sprite };
}
/** Creator may publish subMetas before the new atlas is visible in AssetDB.
 * Read one parent snapshot per attempt. Its subAssets keys are not full UUIDs. */
async function verifyAtlasFrames(plist, atlasId, expected) {
    const deadline = performance.now() + 2000;
    let missing = [...expected];
    const timeout = () => new Error(`等待 Creator 登记图集子图超时：${(0, node_path_1.basename)(plist)}（${atlasId}）\n缺失或类型不符：\n` +
        missing.map(([id, name]) => `${name}（${id}）`).join('\n'));
    while (true) {
        const remaining = deadline - performance.now();
        if (remaining <= 0)
            throw timeout();
        // Bound a slow IPC request too. Real AssetDB errors must propagate to rollback.
        let timer;
        try {
            const atlas = await Promise.race([
                Editor.Message.request('asset-db', 'query-asset-info', atlasId),
                new Promise((_, reject) => { timer = setTimeout(() => reject(timeout()), remaining); }),
            ]);
            const registered = new Set(Object.values(atlas?.uuid === atlasId ? atlas.subAssets ?? {} : {})
                .filter(frame => frame.importer === 'sprite-frame').map(frame => frame.uuid));
            missing = [...expected].filter(([id]) => !registered.has(id));
            if (!missing.length)
                return;
        }
        finally {
            clearTimeout(timer);
        }
        await (0, promises_2.setTimeout)(Math.min(200, deadline - performance.now()));
    }
}
async function importFrames(plist, png, sources) {
    await (0, assets_1.refresh)(png);
    await (0, assets_1.refresh)(plist);
    const meta = await (0, assets_1.getMeta)(plist);
    const sprites = sources.map(source => source.sprite);
    (0, assets_1.checkImported)(meta, sprites);
    const frames = new Map(Object.values(meta.subMetas).filter(frame => frame.importer === 'sprite-frame').map(frame => [frame.name, frame]));
    const replacements = new Map();
    let settingsChanged = false;
    for (const source of sources) {
        const frame = frames.get((0, names_1.frameStem)(source.sprite.name));
        replacements.set(source.frame.uuid, frame.uuid);
        for (const key of asset_conversion_1.spriteSettings) {
            const value = source.frame.userData[key];
            if (value === undefined || frame.userData[key] === value)
                continue;
            frame.userData[key] = value;
            settingsChanged = true;
        }
    }
    if (new Set(replacements.values()).size !== sources.length)
        throw new Error('新图集的子图 UUID 重复。');
    if (settingsChanged && !await Editor.Message.request('asset-db', 'save-asset-meta', meta.uuid, JSON.stringify(meta))) {
        throw new Error('无法保存新图集的九宫格或子图设置。');
    }
    const saved = await (0, assets_1.getMeta)(plist);
    (0, assets_1.checkImported)(saved, sprites, meta);
    const savedFrames = new Map(Object.values(saved.subMetas).map(frame => [frame.uuid, frame]));
    for (const source of sources) {
        const imported = savedFrames.get(replacements.get(source.frame.uuid));
        if (asset_conversion_1.spriteSettings.some(key => source.frame.userData[key] !== undefined && imported?.userData[key] !== source.frame.userData[key])) {
            throw new Error(`Creator 未保留源图的子图设置：${source.path}`);
        }
    }
    const expected = new Map();
    for (const frameId of replacements.values()) {
        const frame = savedFrames.get(frameId);
        if (!frame || (0, assets_1.owner)(frameId) !== saved.uuid)
            throw new Error(`新图集子图归属不符：${(0, node_path_1.basename)(plist)}（${frameId}）`);
        expected.set(frameId, frame.name);
    }
    await verifyAtlasFrames(plist, saved.uuid, expected);
    return replacements;
}
async function convertAtlas(name, clicked, selection, progress = () => { }) {
    name = (0, names_1.fileName)(name.trim());
    if (/\.(plist|png)$/i.test(name))
        throw new Error('请输入图集名称，不带 .plist 或 .png。');
    const selected = [...new Set(selection)];
    if (!selected.includes(clicked) || selected.length < 2)
        throw new Error('请选中至少两张 PNG 散图。');
    const root = await (0, promises_1.realpath)((0, node_path_1.join)(Editor.Project.path, 'assets'));
    const onDisk = [];
    progress((0, messages_1.t)('convertReadImages'));
    for (const id of selected) {
        onDisk.push(await readSource(id));
        progress(`${(0, messages_1.t)('convertReadImages')} ${onDisk.length}/${selected.length}`);
        await (0, promises_2.setImmediate)();
    }
    const inputs = onDisk.map(source => [(0, node_path_1.basename)(source.path), source.png, source.frame.userData.trimType !== 'none']);
    const sprites = packing_1.inCreator ? await (0, packing_1.runImageJob)({ kind: 'prepare', inputs }) : inputs.map(args => (0, codec_1.prepareSprite)(...args));
    const sources = onDisk.map((source, index) => checkSourceGeometry(source, sprites[index]));
    (0, codec_1.assertUnique)(sprites);
    const output = (0, node_path_1.dirname)(sources[selected.indexOf(clicked)].path);
    const plist = (0, node_path_1.join)(output, `${name}.plist`);
    const png = (0, node_path_1.join)(output, `${name}.png`);
    for (const path of [plist, png, `${plist}.meta`, `${png}.meta`]) {
        if (await (0, files_1.readOptional)(path))
            throw new Error(`输出已存在，请更换图集名称：${path}`);
    }
    const bundles = await Promise.all(sources.map(source => (0, asset_conversion_1.bundleDirectory)(root, source.path)));
    if (new Set(bundles).size !== 1)
        throw new Error('请选择同一个 Asset Bundle 内的散图。');
    return (0, asset_conversion_1.migrateAssets)({
        root, bundle: bundles[0], sources: sources.map(source => ({ ...source, data: source.png })),
        oldFrames: new Set(sources.map(source => source.frame.uuid)),
        title: (0, messages_1.t)('convertTitle'), destination: plist, count: sources.length, progress,
        async create(stage, written) {
            progress((0, messages_1.t)('convertBuildAtlas'));
            await (0, files_1.writeAtlas)(plist, sprites, stage, undefined, async () => {
                for (const path of [plist, png]) {
                    const data = await (0, files_1.readOptional)(path);
                    if (!data)
                        throw new Error('Creator 没有生成图集文件：' + path);
                    written.set(path, data);
                }
            });
            return importFrames(plist, png, sources);
        },
    });
}
