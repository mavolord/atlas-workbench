"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.FileRollbackError = void 0;
exports.readOptional = readOptional;
exports.readAtlas = readAtlas;
exports.pngInputNames = pngInputNames;
exports.loadPngInputs = loadPngInputs;
exports.prepareAddition = prepareAddition;
exports.packAddition = packAddition;
exports.packPngFiles = packPngFiles;
exports.splitAtlasImages = splitAtlasImages;
exports.mergeSprites = mergeSprites;
exports.replacementNames = replacementNames;
exports.commitFiles = commitFiles;
exports.writeAtlas = writeAtlas;
exports.commitAtlas = commitAtlas;
exports.exportSprites = exportSprites;
exports.exportImages = exportImages;
const promises_1 = require("node:fs/promises");
const node_path_1 = require("node:path");
const codec_1 = require("./codec");
const names_1 = require("./names");
const packing_1 = require("./packing");
async function readOptional(path) {
    try {
        if (!(await (0, promises_1.lstat)(path)).isFile())
            throw new Error(`不是普通文件：${path}`);
        return await (0, promises_1.readFile)(path);
    }
    catch (error) {
        if (error.code === 'ENOENT')
            return undefined;
        throw error;
    }
}
async function readAtlas(plistPath, frameName) {
    if (packing_1.inCreator)
        return (0, packing_1.runImageJob)({ kind: 'read', path: plistPath, frameName });
    const plist = await readOptional(plistPath);
    if (!plist)
        throw new Error(`找不到图集：${plistPath}`);
    const description = await (0, codec_1.readDescription)(plist);
    const pngPath = (0, node_path_1.join)((0, node_path_1.dirname)(plistPath), description.textureName);
    const png = await readOptional(pngPath);
    if (!png)
        throw new Error(`找不到图集贴图：${pngPath}`);
    const { format, metadata, textureName } = description;
    return { plistPath, pngPath, plist, png, description: { format, metadata, textureName },
        sprites: (0, codec_1.extractSprites)(description, png, frameName) };
}
function pngInputNames(paths) {
    const seen = new Set();
    return paths.map(path => {
        const name = (0, names_1.fileName)((0, node_path_1.basename)(path));
        if ((0, node_path_1.extname)(name).toLowerCase() !== '.png')
            throw new Error(`请选择 PNG：${name}`);
        const key = (0, names_1.nameKey)((0, names_1.frameStem)(name));
        if (seen.has(key))
            throw new Error(`选择了多个同名子图：${name}`);
        seen.add(key);
        return name;
    });
}
async function loadPngInputs(paths) {
    if (packing_1.inCreator)
        return (0, packing_1.runImageJob)({ kind: 'load', paths });
    const names = pngInputNames(paths);
    const sprites = [];
    for (const [i, path] of paths.entries()) {
        const png = await readOptional(path);
        if (!png)
            throw new Error(`找不到图片：${path}`);
        sprites.push((0, codec_1.prepareSprite)(names[i], png));
    }
    return sprites;
}
async function prepareAddition(plistPath, plist, paths) {
    if (packing_1.inCreator)
        return (0, packing_1.runImageJob)({ kind: 'add', plistPath, plist, paths });
    return packAddition(plistPath, plist, paths);
}
// Keep decoded sprite buffers inside one subprocess. Only compressed files and frame geometry cross IPC.
async function packAddition(plistPath, plist, paths) {
    const old = await readAtlas(plistPath);
    if (!old.plist.equals(plist))
        throw new Error(`图集在确认期间发生变化，请重试：${plistPath}`);
    const sprites = mergeSprites(old.sprites, await loadPngInputs(paths));
    const packed = await (0, codec_1.packSprites)(sprites, (0, node_path_1.basename)(old.pngPath), old.description);
    return { old: { pngPath: old.pngPath, plist: old.plist, png: old.png }, frames: frameGeometry(sprites), packed };
}
function frameGeometry(sprites) {
    return sprites.map(({ name, sourceWidth, sourceHeight, left, top, pixels }) => ({
        name, sourceWidth, sourceHeight, left, top, pixels: { width: pixels.width, height: pixels.height },
    }));
}
async function packPngFiles(paths, textureName) {
    if (packing_1.inCreator)
        return (0, packing_1.runImageJob)({ kind: 'create', paths, textureName });
    const sprites = await loadPngInputs(paths);
    return { frames: frameGeometry(sprites), packed: await (0, codec_1.packSprites)(sprites, textureName) };
}
async function splitAtlasImages(path) {
    if (packing_1.inCreator)
        return (0, packing_1.runImageJob)({ kind: 'split', path });
    const { sprites } = await readAtlas(path);
    const { default: sharp } = await import('sharp');
    const images = [];
    for (const sprite of sprites) {
        const { width, height, data } = (0, codec_1.restoreCanvas)(sprite);
        const png = await sharp(data, { raw: { width, height, channels: 4 } })
            .png({ compressionLevel: 4, adaptiveFiltering: true }).toBuffer();
        images.push({ name: sprite.name, data: png });
    }
    return images;
}
/** Keep an existing key and its editor identity when a new PNG replaces it. */
function mergeSprites(existing, incoming) {
    const frames = new Map(existing.map(s => [(0, names_1.nameKey)((0, names_1.frameStem)(s.name)), s]));
    for (const sprite of incoming) {
        const key = (0, names_1.nameKey)((0, names_1.frameStem)(sprite.name));
        const old = frames.get(key);
        if (old)
            checkReplacementName(old.name, sprite.name);
        frames.set(key, old ? { ...sprite, name: old.name, extra: old.extra } : sprite);
    }
    return [...frames.values()];
}
function replacementNames(existing, incoming) {
    const byStem = new Map(existing.map(name => [(0, names_1.nameKey)((0, names_1.frameStem)(name)), name]));
    const replaced = new Set();
    for (const name of incoming) {
        const old = byStem.get((0, names_1.nameKey)((0, names_1.frameStem)(name)));
        if (!old)
            continue;
        checkReplacementName(old, name);
        replaced.add(name);
    }
    return replaced;
}
function checkReplacementName(oldName, newName) {
    // Some exporters omit the file extension from plist keys. Cocos identifies the frame by its stem.
    if ((0, names_1.frameStem)(oldName) !== (0, names_1.frameStem)(newName)) {
        throw new Error(`新图 ${newName} 和现有子图 ${oldName} 的资源名冲突，请让主文件名一致（包括大小写）。`);
    }
}
class FileRollbackError extends Error {
}
exports.FileRollbackError = FileRollbackError;
async function publishNewFile(ready, destination) {
    try {
        await (0, promises_1.link)(ready, destination);
    }
    catch (error) {
        const code = error.code;
        if (code !== 'ENOTSUP' && code !== 'EOPNOTSUPP' && code !== 'EPERM' && code !== 'ENOSYS')
            throw error;
        // Some removable and network volumes have no hard-link support.
        await (0, promises_1.copyFile)(ready, destination, promises_1.constants.COPYFILE_EXCL);
    }
}
/** Stage all bytes before replacing any file; restore completed writes if a later one fails. */
async function commitFiles(writes, stagingRoot, verify) {
    const stage = await (0, promises_1.mkdtemp)((0, node_path_1.join)(stagingRoot, 'atlas-workbench-'));
    const committed = [];
    let preserveBackup = false;
    try {
        for (const [i, item] of writes.entries()) {
            await (0, promises_1.writeFile)((0, node_path_1.join)(stage, `new-${i}`), item.data);
            if (item.before)
                await (0, promises_1.writeFile)((0, node_path_1.join)(stage, `old-${i}`), item.before);
        }
        for (const [i, item] of writes.entries()) {
            const current = await readOptional(item.path);
            if (item.before ? !current?.equals(item.before) : current !== undefined) {
                throw new Error(`文件已被其他操作更改：${item.path}`);
            }
            const ready = (0, node_path_1.join)(stage, `new-${i}`);
            if (item.before)
                await (0, promises_1.rename)(ready, item.path);
            else
                await publishNewFile(ready, item.path);
            committed.push(i);
        }
        await verify?.();
    }
    catch (error) {
        const failures = [];
        for (const i of committed.reverse()) {
            const item = writes[i];
            try {
                if (!(await readOptional(item.path))?.equals(item.data)) {
                    throw new Error(`文件已再次更改：${item.path}`);
                }
                if (item.before)
                    await (0, promises_1.rename)((0, node_path_1.join)(stage, `old-${i}`), item.path);
                else
                    await (0, promises_1.unlink)(item.path);
            }
            catch (failure) {
                failures.push(failure);
            }
        }
        if (failures.length) {
            preserveBackup = true;
            throw new FileRollbackError(`写入失败且未能完整恢复，备份目录：${stage}\n${[error, ...failures].join('\n')}`);
        }
        throw error;
    }
    finally {
        if (!preserveBackup)
            await (0, promises_1.rm)(stage, { recursive: true, force: true }).catch(error => console.warn(error));
    }
}
async function writeAtlas(plistPath, sprites, stagingRoot, old, verify) {
    const pngPath = old?.pngPath ?? (0, node_path_1.join)((0, node_path_1.dirname)(plistPath), `${(0, names_1.frameStem)((0, node_path_1.basename)(plistPath))}.png`);
    const args = [sprites, (0, node_path_1.basename)(pngPath), old?.description];
    const result = packing_1.inCreator ? await (0, packing_1.runImageJob)({ kind: 'pack', args: [...args] }) : await (0, codec_1.packSprites)(...args);
    await commitAtlas(plistPath, pngPath, result, stagingRoot, old, verify);
}
async function commitAtlas(plistPath, pngPath, result, stagingRoot, old, verify) {
    // Never delete or recreate Cocos .meta files during an atlas edit.
    await commitFiles([
        { path: pngPath, data: result.png, before: old?.png },
        { path: plistPath, data: result.plist, before: old?.plist },
    ], stagingRoot, verify && (() => verify(pngPath)));
}
async function exportSprites(sprites, output, stagingRoot, confirmOverwrite) {
    function* encoded() {
        for (const sprite of sprites)
            yield { name: sprite.name, data: (0, codec_1.restoreSprite)(sprite) };
    }
    return exportImages(encoded(), output, stagingRoot, confirmOverwrite);
}
async function exportImages(images, output, stagingRoot, confirmOverwrite) {
    await (0, promises_1.mkdir)(output, { recursive: true });
    const dir = await (0, promises_1.lstat)(output);
    if (!dir.isDirectory() || dir.isSymbolicLink())
        throw new Error(`不是普通输出目录：${output}`);
    const writes = [];
    for (const { name, data } of images) {
        const path = (0, node_path_1.join)(output, `${(0, names_1.fileName)((0, names_1.frameStem)(name))}.png`);
        const before = await readOptional(path);
        if (!before?.equals(data))
            writes.push({ path, data, before });
    }
    const overwrites = writes.filter(item => item.before).map(item => (0, node_path_1.basename)(item.path));
    if (overwrites.length && !await confirmOverwrite?.(overwrites))
        return false;
    if (!writes.length)
        return true;
    await commitFiles(writes, stagingRoot);
    return true;
}
