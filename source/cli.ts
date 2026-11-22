import { mkdir, readFile } from 'node:fs/promises';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { readDescription } from './atlas/codec';
import { commitAtlas, exportImages, packPngFiles, splitAtlasImages } from './atlas/files';
import { fileName, frameStem } from './atlas/names';

const commands = {
    inspect: 'inspect <atlas.plist>',
    pack: 'pack <output.plist> <input.png> [more.png ...]',
    split: 'split <atlas.plist> <output-directory>',
};

async function run([command, ...args]: string[]) {
    if (!command || command === '--help' || command === 'help') return { commands, baseDirectory: process.cwd() };
    const [file, ...inputs] = args;
    if (!file || extname(file).toLowerCase() !== '.plist') throw new Error('需要指定 .plist 路径，使用 --help 查看参数。');
    const plist = resolve(file);
    if (command === 'inspect' && !inputs.length) {
        const { atlas, textureName, format } = await readDescription(await readFile(plist));
        return { plist, texture: join(dirname(plist), textureName), format, size: atlas.metadata.size,
            frames: atlas.frames.map(({ name, sourceSize, rotated }) => ({ name, sourceSize, rotated })) };
    }
    if (command === 'pack' && inputs.length) {
        const name = fileName(frameStem(basename(plist))) + '.png';
        const dir = dirname(plist);
        const texture = join(dir, name);
        const { packed, frames } = await packPngFiles(inputs.map(input => resolve(input)), name);
        await mkdir(dir, { recursive: true });
        await commitAtlas(plist, texture, packed, dir);
        return { plist, texture, frameCount: frames.length };
    }
    if (command === 'split' && inputs.length === 1) {
        const output = resolve(inputs[0]);
        const images = await splitAtlasImages(plist);
        await exportImages(images, output, output, async names => {
            throw new Error(`输出目录已有内容不同的文件：${names.join('、')}`);
        });
        return { plist, files: images.map(({ name }) => join(output, frameStem(name) + '.png')) };
    }
    throw new Error('命令或参数数量无效，使用 --help 查看用法。');
}

run(process.argv.slice(2)).then(
    result => console.log(JSON.stringify({ ok: true, ...result })),
    error => {
        console.error(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }));
        process.exitCode = 1;
    },
);
