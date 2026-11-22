import { constants, copyFile, link, lstat, mkdir, mkdtemp, readFile, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';
import { extractSprites, packSprites, prepareSprite, readDescription, restoreCanvas, restoreSprite } from './codec';
import type { FrameGeometry, Sprite } from './codec';
import { fileName, frameStem, nameKey } from './names';
import { inCreator, runImageJob } from './packing';

export async function readOptional(path: string): Promise<Buffer | undefined> {
    try {
        if (!(await lstat(path)).isFile()) throw new Error(`不是普通文件：${path}`);
        return await readFile(path);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
        throw error;
    }
}

export type AtlasSnapshot = { pngPath: string; plist: Buffer; png: Buffer };
export type AtlasOnDisk = AtlasSnapshot & {
    plistPath: string; sprites: Sprite[];
    description: Pick<Awaited<ReturnType<typeof readDescription>>, 'format' | 'metadata' | 'textureName'>;
};

export async function readAtlas(plistPath: string, frameName?: string | readonly string[]): Promise<AtlasOnDisk> {
    if (inCreator) return runImageJob({ kind: 'read', path: plistPath, frameName });
    const plist = await readOptional(plistPath);
    if (!plist) throw new Error(`找不到图集：${plistPath}`);
    const description = await readDescription(plist);
    const pngPath = join(dirname(plistPath), description.textureName);
    const png = await readOptional(pngPath);
    if (!png) throw new Error(`找不到图集贴图：${pngPath}`);
    const { format, metadata, textureName } = description;
    return { plistPath, pngPath, plist, png, description: { format, metadata, textureName },
        sprites: extractSprites(description, png, frameName) };
}

export function pngInputNames(paths: readonly string[]): string[] {
    const seen = new Set<string>();
    return paths.map(path => {
        const name = fileName(basename(path));
        if (extname(name).toLowerCase() !== '.png') throw new Error(`请选择 PNG：${name}`);
        const key = nameKey(frameStem(name));
        if (seen.has(key)) throw new Error(`选择了多个同名子图：${name}`);
        seen.add(key);
        return name;
    });
}

export async function loadPngInputs(paths: readonly string[]): Promise<Sprite[]> {
    if (inCreator) return runImageJob({ kind: 'load', paths });
    const names = pngInputNames(paths);
    const sprites: Sprite[] = [];
    for (const [i, path] of paths.entries()) {
        const png = await readOptional(path);
        if (!png) throw new Error(`找不到图片：${path}`);
        sprites.push(prepareSprite(names[i], png));
    }
    return sprites;
}

export async function prepareAddition(plistPath: string, plist: Buffer, paths: readonly string[]) {
    if (inCreator) return runImageJob({ kind: 'add', plistPath, plist, paths });
    return packAddition(plistPath, plist, paths);
}

// Keep decoded sprite buffers inside one subprocess. Only compressed files and frame geometry cross IPC.
export async function packAddition(plistPath: string, plist: Buffer, paths: readonly string[]): Promise<{
    old: AtlasSnapshot; frames: FrameGeometry[]; packed: PackedAtlas;
}> {
    const old = await readAtlas(plistPath);
    if (!old.plist.equals(plist)) throw new Error(`图集在确认期间发生变化，请重试：${plistPath}`);
    const sprites = mergeSprites(old.sprites, await loadPngInputs(paths));
    const packed = await packSprites(sprites, basename(old.pngPath), old.description);
    return { old: { pngPath: old.pngPath, plist: old.plist, png: old.png }, frames: frameGeometry(sprites), packed };
}

function frameGeometry(sprites: readonly Sprite[]): FrameGeometry[] {
    return sprites.map(({ name, sourceWidth, sourceHeight, left, top, pixels }) => ({
        name, sourceWidth, sourceHeight, left, top, pixels: { width: pixels.width, height: pixels.height },
    }));
}

export async function packPngFiles(paths: readonly string[], textureName: string): Promise<{ frames: FrameGeometry[]; packed: PackedAtlas }> {
    if (inCreator) return runImageJob({ kind: 'create', paths, textureName });
    const sprites = await loadPngInputs(paths);
    return { frames: frameGeometry(sprites), packed: await packSprites(sprites, textureName) };
}

type ExportImage = { name: string; data: Buffer };

export async function splitAtlasImages(path: string): Promise<ExportImage[]> {
    if (inCreator) return runImageJob({ kind: 'split', path });
    const { sprites } = await readAtlas(path);
    const { default: sharp } = await import('sharp');
    const images: ExportImage[] = [];
    for (const sprite of sprites) {
        const { width, height, data } = restoreCanvas(sprite);
        const png = await sharp(data, { raw: { width, height, channels: 4 } })
            .png({ compressionLevel: 4, adaptiveFiltering: true }).toBuffer();
        images.push({ name: sprite.name, data: png });
    }
    return images;
}

/** Keep an existing key and its editor identity when a new PNG replaces it. */
export function mergeSprites(existing: readonly Sprite[], incoming: readonly Sprite[]): Sprite[] {
    const frames = new Map(existing.map(s => [nameKey(frameStem(s.name)), s]));
    for (const sprite of incoming) {
        const key = nameKey(frameStem(sprite.name));
        const old = frames.get(key);
        if (old) checkReplacementName(old.name, sprite.name);
        frames.set(key, old ? { ...sprite, name: old.name, extra: old.extra } : sprite);
    }
    return [...frames.values()];
}

export function replacementNames(existing: readonly string[], incoming: readonly string[]): Set<string> {
    const byStem = new Map(existing.map(name => [nameKey(frameStem(name)), name]));
    const replaced = new Set<string>();
    for (const name of incoming) {
        const old = byStem.get(nameKey(frameStem(name)));
        if (!old) continue;
        checkReplacementName(old, name);
        replaced.add(name);
    }
    return replaced;
}

function checkReplacementName(oldName: string, newName: string): void {
    // Some exporters omit the file extension from plist keys. Cocos identifies the frame by its stem.
    if (frameStem(oldName) !== frameStem(newName)) {
        throw new Error(`新图 ${newName} 和现有子图 ${oldName} 的资源名冲突，请让主文件名一致（包括大小写）。`);
    }
}

type Write = { path: string; data: Buffer; before?: Buffer };

export class FileRollbackError extends Error {}

async function publishNewFile(ready: string, destination: string): Promise<void> {
    try {
        await link(ready, destination);
    } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== 'ENOTSUP' && code !== 'EOPNOTSUPP' && code !== 'EPERM' && code !== 'ENOSYS') throw error;
        // Some removable and network volumes have no hard-link support.
        await copyFile(ready, destination, constants.COPYFILE_EXCL);
    }
}

/** Stage all bytes before replacing any file; restore completed writes if a later one fails. */
export async function commitFiles(writes: readonly Write[], stagingRoot: string, verify?: () => Promise<void>): Promise<void> {
    const stage = await mkdtemp(join(stagingRoot, 'atlas-workbench-'));
    const committed: number[] = [];
    let preserveBackup = false;
    try {
        for (const [i, item] of writes.entries()) {
            await writeFile(join(stage, `new-${i}`), item.data);
            if (item.before) await writeFile(join(stage, `old-${i}`), item.before);
        }
        for (const [i, item] of writes.entries()) {
            const current = await readOptional(item.path);
            if (item.before ? !current?.equals(item.before) : current !== undefined) {
                throw new Error(`文件已被其他操作更改：${item.path}`);
            }
            const ready = join(stage, `new-${i}`);
            if (item.before) await rename(ready, item.path);
            else await publishNewFile(ready, item.path);
            committed.push(i);
        }
        await verify?.();
    } catch (error) {
        const failures: unknown[] = [];
        for (const i of committed.reverse()) {
            const item = writes[i];
            try {
                if (!(await readOptional(item.path))?.equals(item.data)) {
                    throw new Error(`文件已再次更改：${item.path}`);
                }
                if (item.before) await rename(join(stage, `old-${i}`), item.path);
                else await unlink(item.path);
            } catch (failure) { failures.push(failure); }
        }
        if (failures.length) {
            preserveBackup = true;
            throw new FileRollbackError(`写入失败且未能完整恢复，备份目录：${stage}\n${[error, ...failures].join('\n')}`);
        }
        throw error;
    } finally {
        if (!preserveBackup) await rm(stage, { recursive: true, force: true }).catch(error => console.warn(error));
    }
}

export async function writeAtlas(
    plistPath: string, sprites: readonly Sprite[], stagingRoot: string, old?: AtlasOnDisk,
    verify?: (pngPath: string) => Promise<void>,
): Promise<void> {
    const pngPath = old?.pngPath ?? join(dirname(plistPath), `${frameStem(basename(plistPath))}.png`);
    const args = [sprites, basename(pngPath), old?.description] as const;
    const result = inCreator ? await runImageJob({ kind: 'pack', args: [...args] }) : await packSprites(...args);
    await commitAtlas(plistPath, pngPath, result, stagingRoot, old, verify);
}

type PackedAtlas = Awaited<ReturnType<typeof packSprites>>;

export async function commitAtlas(
    plistPath: string, pngPath: string, result: PackedAtlas, stagingRoot: string, old?: AtlasSnapshot,
    verify?: (pngPath: string) => Promise<void>,
): Promise<void> {
    // Never delete or recreate Cocos .meta files during an atlas edit.
    await commitFiles([
        { path: pngPath, data: result.png, before: old?.png },
        { path: plistPath, data: result.plist, before: old?.plist },
    ], stagingRoot, verify && (() => verify(pngPath)));
}

export async function exportSprites(
    sprites: readonly Sprite[], output: string, stagingRoot: string,
    confirmOverwrite?: (names: string[]) => Promise<boolean>,
): Promise<boolean> {
    function* encoded() {
        for (const sprite of sprites) yield { name: sprite.name, data: restoreSprite(sprite) };
    }
    return exportImages(encoded(), output, stagingRoot, confirmOverwrite);
}

export async function exportImages(
    images: Iterable<ExportImage>, output: string, stagingRoot: string,
    confirmOverwrite?: (names: string[]) => Promise<boolean>,
): Promise<boolean> {
    await mkdir(output, { recursive: true });
    const dir = await lstat(output);
    if (!dir.isDirectory() || dir.isSymbolicLink()) throw new Error(`不是普通输出目录：${output}`);
    const writes: Write[] = [];
    for (const { name, data } of images) {
        const path = join(output, `${fileName(frameStem(name))}.png`);
        const before = await readOptional(path);
        if (!before?.equals(data)) writes.push({ path, data, before });
    }
    const overwrites = writes.filter(item => item.before).map(item => basename(item.path));
    if (overwrites.length && !await confirmOverwrite?.(overwrites)) return false;
    if (!writes.length) return true;
    await commitFiles(writes, stagingRoot);
    return true;
}
