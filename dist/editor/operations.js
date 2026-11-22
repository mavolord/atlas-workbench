"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.confirm = confirm;
exports.target = target;
exports.defaultAtlasName = defaultAtlasName;
exports.create = create;
exports.add = add;
exports.addDropped = addDropped;
exports.remove = remove;
exports.split = split;
exports.readSpriteFrames = readSpriteFrames;
exports.splitFrame = splitFrame;
exports.exportPanelFrame = exportPanelFrame;
const promises_1 = require("node:fs/promises");
const node_path_1 = require("node:path");
const node_perf_hooks_1 = require("node:perf_hooks");
const codec_1 = require("../atlas/codec");
const files_1 = require("../atlas/files");
const names_1 = require("../atlas/names");
const assets_1 = require("./assets");
const drag_settings_1 = require("./drag-settings");
const messages_1 = require("./messages");
async function confirm(title, detail) {
    const result = await Editor.Dialog.warn(title, { detail, buttons: [(0, messages_1.t)('cancel'), (0, messages_1.t)('confirm')], default: 0, cancel: 0 });
    return result.response === 1;
}
async function target(uuid) {
    const asset = await (0, assets_1.query)(uuid);
    if (!(0, assets_1.isAtlas)(asset))
        throw new Error('请选择一个 plist 图集。');
    return (0, assets_1.projectAssetPath)(asset);
}
async function save(plistPath, sprites, old, progress) {
    await saveWithImport(plistPath, sprites, (stage, verify) => (0, files_1.writeAtlas)(plistPath, sprites, stage, old, verify), old, progress);
}
async function saveWithImport(plistPath, sprites, write, old, progress, timing) {
    const previous = old && await (0, assets_1.getMeta)(plistPath);
    const previousTexture = old && await (0, assets_1.getMeta)(old.pngPath);
    // The editing workflow owns a plist/PNG pair. An externally named companion may
    // be shared by several atlases and is safe to read but not to overwrite here.
    if (old && (0, node_path_1.basename)(old.pngPath) !== `${(0, names_1.frameStem)((0, node_path_1.basename)(plistPath))}.png`) {
        throw new Error('编辑已有图集时要求 plist 与 PNG 同名；仍可拆分这个图集。');
    }
    let importAttempted = false;
    try {
        progress?.((0, messages_1.t)('createPack'));
        await write(await (0, assets_1.stagingRoot)(), async (pngPath) => {
            importAttempted = true;
            progress?.((0, messages_1.t)('createImport'));
            const importStarted = node_perf_hooks_1.performance.now();
            await (0, assets_1.refresh)(pngPath);
            await (0, assets_1.refresh)(plistPath);
            const texture = await (0, assets_1.getMeta)(pngPath);
            if (previousTexture && texture.uuid !== previousTexture.uuid)
                throw new Error('Creator 导入后的贴图 UUID 发生变化。');
            (0, assets_1.checkImported)(await (0, assets_1.getMeta)(plistPath), sprites, previous);
            if (timing)
                timing.importMs = Math.round(node_perf_hooks_1.performance.now() - importStarted);
        });
    }
    catch (error) {
        if (importAttempted) {
            try {
                await (0, assets_1.refresh)((0, node_path_1.dirname)(plistPath));
                if (previous && old && (await (0, files_1.readOptional)(plistPath))?.equals(old.plist)) {
                    if (previousTexture)
                        await restoreEditorSettings(old.pngPath, previousTexture);
                    await restoreEditorSettings(plistPath, previous);
                }
            }
            catch (recoveryError) {
                throw new Error(`${error}\nCreator 资源恢复检查失败：${recoveryError}`);
            }
        }
        throw error;
    }
}
async function restoreEditorSettings(path, previous) {
    const now = await (0, assets_1.getMeta)(path);
    if (JSON.stringify(now) === JSON.stringify(previous))
        return;
    if (!await Editor.Message.request('asset-db', 'save-asset-meta', now.uuid, JSON.stringify(previous))) {
        throw new Error(`无法恢复资源导入设置：${path}`);
    }
}
async function confirmReplacements(old, incoming) {
    const matching = (0, files_1.replacementNames)(old.sprites.map(sprite => sprite.name), incoming.map(sprite => sprite.name));
    return !matching.size || confirm((0, messages_1.t)('replaceTitle'), [...matching].join('\n'));
}
function creationSelection(clicked, selection) {
    return selection.includes(clicked) ? [...new Set(selection)] : [clicked];
}
async function defaultAtlasName(clicked, selection, convert) {
    const ordered = convert ? [clicked] : creationSelection(clicked, selection).reverse();
    for (const id of ordered) {
        const asset = await (0, assets_1.query)(id);
        if ((0, assets_1.isImage)(asset))
            return (0, node_path_1.basename)((0, node_path_1.dirname)(asset.file));
    }
    throw new Error('请在资源管理器选择 PNG 散图。');
}
async function create(name, clicked, selection, progress) {
    name = (0, names_1.fileName)(name.trim());
    if (/\.(plist|png)$/i.test(name))
        throw new Error('请输入图集名称，不带 .plist 或 .png。');
    progress?.((0, messages_1.t)('createResolve'));
    const images = (await Promise.all(creationSelection(clicked, selection).map(assets_1.query))).filter(assets_1.isImage);
    if (!images.length)
        throw new Error('请在资源管理器选择 PNG 散图。');
    const paths = await Promise.all(images.map(asset => (0, assets_1.projectAssetPath)(asset)));
    const plistPath = (0, node_path_1.join)((0, node_path_1.dirname)(paths[paths.length - 1]), `${name}.plist`);
    const pngPath = (0, node_path_1.join)((0, node_path_1.dirname)(plistPath), `${name}.png`);
    if (paths.some(path => (0, names_1.nameKey)(path) === (0, names_1.nameKey)(pngPath)))
        throw new Error('图集名称会覆盖选中的源图片，请换一个名称。');
    const hasAtlas = !!await (0, files_1.readOptional)(plistPath);
    if (!hasAtlas && await (0, files_1.readOptional)(pngPath))
        throw new Error(`输出位置已有同名 PNG：${pngPath}`);
    if (hasAtlas) {
        progress?.((0, messages_1.t)('createWaitMerge'));
        if (!await confirm((0, messages_1.t)('mergeTitle'), plistPath))
            return false;
    }
    progress?.((0, messages_1.t)('convertReadImages'));
    if (!hasAtlas) {
        const started = node_perf_hooks_1.performance.now();
        progress?.((0, messages_1.t)('createPack'));
        const { frames, packed } = await (0, files_1.packPngFiles)(paths, (0, node_path_1.basename)(pngPath));
        const ready = node_perf_hooks_1.performance.now();
        const timing = {};
        await saveWithImport(plistPath, frames, (stage, verify) => (0, files_1.commitAtlas)(plistPath, pngPath, packed, stage, undefined, verify), undefined, progress, timing);
        console.info('[atlas-workbench] 新建合图耗时', { frames: frames.length, packMs: Math.round(ready - started),
            writeMs: Math.round(node_perf_hooks_1.performance.now() - ready) - (timing.importMs ?? 0), importMs: timing.importMs });
        return true;
    }
    const old = await (0, files_1.readAtlas)(plistPath);
    const incoming = await (0, files_1.loadPngInputs)(paths);
    progress?.((0, messages_1.t)('createWaitReplace'));
    if (!await confirmReplacements(old, incoming))
        return false;
    await save(plistPath, (0, files_1.mergeSprites)(old.sprites, incoming), old, progress);
    return true;
}
async function add(uuid) {
    const path = await target(uuid);
    const result = await Editor.Dialog.select({ type: 'file', path: (0, node_path_1.dirname)(path), multi: true,
        filters: [{ name: 'PNG', extensions: ['png'] }] });
    const files = result.filePaths;
    if (result.canceled || !files.length)
        return false;
    return addFiles(path, files);
}
async function addFiles(path, files, dropped = false, started = node_perf_hooks_1.performance.now()) {
    const [plist, resolved] = await Promise.all([(0, files_1.readOptional)(path), Promise.all(files.map(file => (0, promises_1.realpath)(file)))]);
    if (!plist)
        throw new Error(`找不到图集：${path}`);
    const description = await (0, codec_1.readDescription)(plist);
    const pngPath = (0, node_path_1.join)((0, node_path_1.dirname)(path), description.textureName);
    if (resolved.some(file => (0, names_1.nameKey)(file) === (0, names_1.nameKey)(pngPath)))
        throw new Error('请选择散图，不能将合图贴图加入自身。');
    if (description.textureName !== `${(0, names_1.frameStem)((0, node_path_1.basename)(path))}.png`) {
        throw new Error('编辑已有图集时要求 plist 与 PNG 同名；仍可拆分这个图集。');
    }
    const incoming = (0, files_1.pngInputNames)(files);
    const matching = (0, files_1.replacementNames)(description.atlas.frames.map(frame => frame.name), incoming);
    const previewMs = Math.round(node_perf_hooks_1.performance.now() - started);
    if (dropped) {
        const changes = incoming.map(name => `${(0, messages_1.t)(matching.has(name) ? 'dropReplace' : 'dropAdd')} ${name}`);
        if (!await confirm((0, messages_1.t)('dropConfirm'), `${path}\n\n${changes.join('\n')}`))
            return false;
    }
    else if (matching.size && !await confirm((0, messages_1.t)('replaceTitle'), [...matching].join('\n')))
        return false;
    const packingStarted = node_perf_hooks_1.performance.now();
    const { old, frames, packed } = await (0, files_1.prepareAddition)(path, plist, files);
    const packMs = Math.round(node_perf_hooks_1.performance.now() - packingStarted);
    const timing = {};
    const writeStarted = node_perf_hooks_1.performance.now();
    await saveWithImport(path, frames, (stage, verify) => (0, files_1.commitAtlas)(path, old.pngPath, packed, stage, old, verify), old, undefined, timing);
    const writeAndImportMs = Math.round(node_perf_hooks_1.performance.now() - writeStarted);
    console.info(`[atlas-workbench] 添加散图耗时 ${(0, node_path_1.basename)(path)} (${files.length} PNG)`, { previewMs, packMs, writeMs: Math.max(0, writeAndImportMs - (timing.importMs ?? 0)), importMs: timing.importMs });
    return true;
}
async function addDropped(uuid, entries) {
    const started = node_perf_hooks_1.performance.now();
    const path = await target(uuid);
    const files = new Set();
    for (const entry of entries) {
        if (!(0, node_path_1.isAbsolute)(entry))
            throw new Error('拖入的文件必须有有效的磁盘路径。');
        const item = await (0, promises_1.lstat)(entry);
        if (item.isDirectory()) {
            const children = await (0, promises_1.readdir)(entry, { withFileTypes: true });
            for (const child of children) {
                if (child.isFile() && /\.png$/i.test(child.name))
                    files.add((0, node_path_1.join)(entry, child.name));
            }
        }
        else if (item.isFile() && /\.png$/i.test(entry)) {
            files.add(entry);
        }
    }
    if (!files.size)
        throw new Error('请拖入 PNG 文件，或包含 PNG 的文件夹。');
    return addFiles(path, [...files], true, started);
}
async function remove(clicked, selection) {
    const atlasId = (0, assets_1.owner)(clicked);
    const path = await target(atlasId);
    const old = await (0, files_1.readAtlas)(path);
    const selected = selection.includes(clicked) ? selection : [clicked];
    const assets = await Promise.all([...new Set(selected)].map(assets_1.query));
    if (assets.some(asset => !(0, assets_1.isAtlasFrame)(asset) || (0, assets_1.owner)(asset.uuid) !== atlasId)) {
        throw new Error('请只选择同一张图集内的子图。');
    }
    const meta = await (0, assets_1.getMeta)(atlasId);
    const names = new Map(Object.values(meta.subMetas).map(frame => [frame.uuid, frame.name]));
    const deleting = new Set(assets.map(asset => names.get(asset.uuid)));
    const removed = old.sprites.filter(s => deleting.has((0, names_1.frameStem)(s.name)));
    if (removed.length !== deleting.size || !removed.length)
        throw new Error('选区与 plist 子图不一致，请刷新图集后重试。');
    const remaining = old.sprites.filter(s => !deleting.has((0, names_1.frameStem)(s.name)));
    if (!remaining.length)
        throw new Error('图集至少要保留一张子图。');
    if (!await confirm((0, messages_1.t)('deleteTitle'), `${(0, node_path_1.basename)(path)}\n${removed.map(s => s.name).join('\n')}`))
        return false;
    await save(path, remaining, old);
    return true;
}
async function split(uuid) {
    const path = await target(uuid);
    const started = node_perf_hooks_1.performance.now();
    const images = await (0, files_1.splitAtlasImages)(path);
    const ready = node_perf_hooks_1.performance.now();
    const output = (0, node_path_1.join)((0, node_path_1.dirname)(path), (0, names_1.fileName)((0, names_1.frameStem)((0, node_path_1.basename)(path))));
    let promptMs = 0;
    const wrote = await (0, files_1.exportImages)(images, output, await (0, assets_1.stagingRoot)(), async (names) => {
        const prompt = node_perf_hooks_1.performance.now();
        const answer = await confirm((0, messages_1.t)('overwriteExportsTitle'), names.join('\n'));
        promptMs += node_perf_hooks_1.performance.now() - prompt;
        return answer;
    });
    if (!wrote)
        return false;
    const written = node_perf_hooks_1.performance.now();
    await (0, assets_1.refresh)(output);
    console.info('[atlas-workbench] 拆分合图耗时', { frames: images.length, splitMs: Math.round(ready - started),
        writeMs: Math.round(written - ready - promptMs), importMs: Math.round(node_perf_hooks_1.performance.now() - written) });
    return true;
}
async function readSpriteFrames(input) {
    const ids = [...new Set(typeof input === 'string' ? [input] : input)];
    if (!ids.length)
        throw new Error((0, messages_1.t)('dropOneFrame'));
    const groups = new Map();
    for (const id of ids) {
        if (!(0, assets_1.isAtlasFrame)(await (0, assets_1.query)(id)))
            throw new Error((0, messages_1.t)('dropOneFrame'));
        const atlas = (0, assets_1.owner)(id);
        if (!groups.has(atlas))
            groups.set(atlas, []);
        groups.get(atlas).push(id);
    }
    const result = new Map();
    const outputNames = new Set();
    for (const [atlas, selected] of groups) {
        const path = await target(atlas);
        const meta = await (0, assets_1.getMeta)(atlas);
        const byId = new Map(Object.values(meta.subMetas).map(frame => [frame.uuid, frame.name]));
        const names = selected.map(id => {
            const name = byId.get(id);
            if (!name)
                throw new Error('子图已不存在，请刷新图集后重试。');
            const key = (0, names_1.nameKey)(name);
            if (outputNames.has(key))
                throw new Error(`选中的子图有同名输出：${name}.png`);
            outputNames.add(key);
            return name;
        });
        const old = await (0, files_1.readAtlas)(path, names);
        const sprites = new Map(old.sprites.map(sprite => [(0, names_1.frameStem)(sprite.name), sprite]));
        selected.forEach((id, index) => {
            const sprite = sprites.get(names[index]);
            if (!sprite)
                throw new Error('子图与 plist 不一致，请刷新图集后重试。');
            result.set(id, { path, pngPath: old.pngPath, sprite });
        });
    }
    return ids.map(id => result.get(id));
}
async function splitFrame(input, folderUuid) {
    let directory = '';
    if (folderUuid) {
        const folder = await (0, assets_1.query)(folderUuid);
        if (!folder.isDirectory)
            throw new Error('请把子图拖到项目文件夹。');
        directory = await (0, assets_1.projectAssetPath)(folder, true);
    }
    return exportSelected(input, directory, !!folderUuid);
}
async function exportPanelFrame(input, directory) {
    return exportSelected(input, directory && await (0, drag_settings_1.requireExportDirectory)(directory), false);
}
async function exportSelected(input, directory, notify) {
    const frames = await readSpriteFrames(input);
    const first = frames[0];
    if (!directory && frames.some(frame => frame.path !== first.path)) {
        throw new Error((0, messages_1.t)('dropChooseBatchDirectory'));
    }
    const output = directory || (0, node_path_1.join)((0, node_path_1.dirname)(first.path), (0, names_1.fileName)((0, names_1.frameStem)((0, node_path_1.basename)(first.path))));
    const textures = new Set(await Promise.all([...new Set(frames.map(frame => frame.pngPath))].map(async (path) => (0, names_1.nameKey)(await (0, promises_1.realpath)(path)))));
    const destinations = frames.map(({ sprite }) => (0, node_path_1.join)(output, `${(0, names_1.fileName)((0, names_1.frameStem)(sprite.name))}.png`));
    if (destinations.some(path => textures.has((0, names_1.nameKey)(path))))
        throw new Error((0, messages_1.t)('dropAtlasTextureConflict'));
    const local = (0, node_path_1.relative)(await (0, promises_1.realpath)((0, node_path_1.join)(Editor.Project.path, 'assets')), output);
    const inProject = local !== '..' && !local.startsWith(`..${node_path_1.sep}`) && !(0, node_path_1.isAbsolute)(local);
    if (!await (0, files_1.exportSprites)(frames.map(frame => frame.sprite), output, inProject ? await (0, assets_1.stagingRoot)() : output, names => confirm((0, messages_1.t)('overwriteExportsTitle'), names.join('\n'))))
        return false;
    if (inProject)
        await (0, assets_1.refresh)(output);
    if (notify) {
        Editor.Task.addNotice({ title: (0, messages_1.t)('frameExportReady'),
            message: destinations.map(path => (0, node_path_1.relative)(Editor.Project.path, path)).join('\n'), type: 'success', timeout: 3500 });
    }
    return true;
}
