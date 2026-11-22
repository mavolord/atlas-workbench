import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { restoreSprite } from '../atlas/codec';
import { fileName, frameStem } from '../atlas/names';
import { stagingRoot } from './assets';
import { readSpriteFrames } from './operations';

export async function stageSpriteDragFiles(ids: string[]): Promise<string[]> {
    const frames = await readSpriteFrames(ids);
    const dir = await mkdtemp(join(await stagingRoot(), 'drag-file-'));
    const files: string[] = [];
    const cleanup = () => rm(dir, { recursive: true, force: true }).catch(error => console.warn(error));
    try {
        for (const { sprite } of frames) {
            const path = join(dir, fileName(frameStem(sprite.name)) + '.png');
            await writeFile(path, restoreSprite(sprite), { flag: 'wx' });
            files.push(path);
        }
    } catch (error) {
        await cleanup();
        throw error;
    }
    setTimeout(() => { void cleanup(); }, 15 * 60 * 1000).unref();
    return files;
}
