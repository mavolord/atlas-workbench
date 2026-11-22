"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const promises_1 = require("node:fs/promises");
const node_path_1 = require("node:path");
const codec_1 = require("./atlas/codec");
const files_1 = require("./atlas/files");
const names_1 = require("./atlas/names");
const commands = {
    inspect: 'inspect <atlas.plist>',
    pack: 'pack <output.plist> <input.png> [more.png ...]',
    split: 'split <atlas.plist> <output-directory>',
};
async function run([command, ...args]) {
    if (!command || command === '--help' || command === 'help')
        return { commands, baseDirectory: process.cwd() };
    const [file, ...inputs] = args;
    if (!file || (0, node_path_1.extname)(file).toLowerCase() !== '.plist')
        throw new Error('需要指定 .plist 路径，使用 --help 查看参数。');
    const plist = (0, node_path_1.resolve)(file);
    if (command === 'inspect' && !inputs.length) {
        const { atlas, textureName, format } = await (0, codec_1.readDescription)(await (0, promises_1.readFile)(plist));
        return { plist, texture: (0, node_path_1.join)((0, node_path_1.dirname)(plist), textureName), format, size: atlas.metadata.size,
            frames: atlas.frames.map(({ name, sourceSize, rotated }) => ({ name, sourceSize, rotated })) };
    }
    if (command === 'pack' && inputs.length) {
        const name = (0, names_1.fileName)((0, names_1.frameStem)((0, node_path_1.basename)(plist))) + '.png';
        const dir = (0, node_path_1.dirname)(plist);
        const texture = (0, node_path_1.join)(dir, name);
        const { packed, frames } = await (0, files_1.packPngFiles)(inputs.map(input => (0, node_path_1.resolve)(input)), name);
        await (0, promises_1.mkdir)(dir, { recursive: true });
        await (0, files_1.commitAtlas)(plist, texture, packed, dir);
        return { plist, texture, frameCount: frames.length };
    }
    if (command === 'split' && inputs.length === 1) {
        const output = (0, node_path_1.resolve)(inputs[0]);
        const images = await (0, files_1.splitAtlasImages)(plist);
        await (0, files_1.exportImages)(images, output, output, async (names) => {
            throw new Error(`输出目录已有内容不同的文件：${names.join('、')}`);
        });
        return { plist, files: images.map(({ name }) => (0, node_path_1.join)(output, (0, names_1.frameStem)(name) + '.png')) };
    }
    throw new Error('命令或参数数量无效，使用 --help 查看用法。');
}
run(process.argv.slice(2)).then(result => console.log(JSON.stringify({ ok: true, ...result })), error => {
    console.error(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }));
    process.exitCode = 1;
});
