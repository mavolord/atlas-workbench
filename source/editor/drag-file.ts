import { mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { restoreSprite } from '../atlas/codec';
import { fileName, frameStem } from '../atlas/names';
import { stagingRoot } from './assets';
import { readSpriteFrame } from './operations';

export async function stageSpriteDragFile(uuid: string): Promise<string> {
    const { sprite } = await readSpriteFrame(uuid);
    const png = restoreSprite(sprite);
    const name = `${fileName(frameStem(sprite.name))}.png`;
    const dir = await mkdtemp(join(await stagingRoot(), 'drag-file-'));
    const file = join(dir, name);
    async function cleanup(): Promise<void> {
        await unlink(file).catch(() => {});
        await rmdir(dir).catch(() => {});
    }
    try {
        await writeFile(file, png, { flag: 'wx' });
    } catch (error) {
        await cleanup();
        throw error;
    }
    // Explorer or Finder may still be reading the source after the drag ends.
    setTimeout(() => { void cleanup(); }, 15 * 60 * 1000).unref();
    return file;
}
