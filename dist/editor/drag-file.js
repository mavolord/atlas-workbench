"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.stageSpriteDragFiles = stageSpriteDragFiles;
const promises_1 = require("node:fs/promises");
const node_path_1 = require("node:path");
const codec_1 = require("../atlas/codec");
const names_1 = require("../atlas/names");
const assets_1 = require("./assets");
const operations_1 = require("./operations");
async function stageSpriteDragFiles(ids) {
    const frames = await (0, operations_1.readSpriteFrames)(ids);
    const dir = await (0, promises_1.mkdtemp)((0, node_path_1.join)(await (0, assets_1.stagingRoot)(), 'drag-file-'));
    const files = [];
    const cleanup = () => (0, promises_1.rm)(dir, { recursive: true, force: true }).catch(error => console.warn(error));
    try {
        for (const { sprite } of frames) {
            const path = (0, node_path_1.join)(dir, (0, names_1.fileName)((0, names_1.frameStem)(sprite.name)) + '.png');
            await (0, promises_1.writeFile)(path, (0, codec_1.restoreSprite)(sprite), { flag: 'wx' });
            files.push(path);
        }
    }
    catch (error) {
        await cleanup();
        throw error;
    }
    setTimeout(() => { void cleanup(); }, 15 * 60 * 1000).unref();
    return files;
}
