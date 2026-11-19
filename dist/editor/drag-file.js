"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.stageSpriteDragFile = stageSpriteDragFile;
const promises_1 = require("node:fs/promises");
const node_path_1 = require("node:path");
const codec_1 = require("../atlas/codec");
const names_1 = require("../atlas/names");
const assets_1 = require("./assets");
const operations_1 = require("./operations");
async function stageSpriteDragFile(uuid) {
    const { sprite } = await (0, operations_1.readSpriteFrame)(uuid);
    const png = (0, codec_1.restoreSprite)(sprite);
    const name = `${(0, names_1.fileName)((0, names_1.frameStem)(sprite.name))}.png`;
    const dir = await (0, promises_1.mkdtemp)((0, node_path_1.join)(await (0, assets_1.stagingRoot)(), 'drag-file-'));
    const file = (0, node_path_1.join)(dir, name);
    async function cleanup() {
        await (0, promises_1.unlink)(file).catch(() => { });
        await (0, promises_1.rmdir)(dir).catch(() => { });
    }
    try {
        await (0, promises_1.writeFile)(file, png, { flag: 'wx' });
    }
    catch (error) {
        await cleanup();
        throw error;
    }
    // Explorer or Finder may still be reading the source after the drag ends.
    setTimeout(() => { void cleanup(); }, 15 * 60 * 1000).unref();
    return file;
}
