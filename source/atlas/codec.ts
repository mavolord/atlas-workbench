import { PNG } from 'pngjs';
import type { AtlasFrame, PlistValue } from '@jeansoft/cocos-atlas-tool' with { 'resolution-mode': 'import' };
import { fileName, frameStem, nameKey } from './names';
import { composeAtlas } from './compose-atlas';

export const MAX_ATLAS_SIDE = 4096;
const MAX_DECODE_SIDE = 8192;
const PADDING = 2;
const EXTRUDE = 1;

export type Bitmap = { width: number; height: number; data: Buffer };
type Dict = { [key: string]: PlistValue };
type Format = 2 | 3;

export interface Sprite {
    name: string;
    /** Upright pixels inside the trim rectangle. The original canvas is described separately. */
    pixels: Bitmap;
    sourceWidth: number;
    sourceHeight: number;
    left: number;
    top: number;
    extra?: Dict;
}

export type FrameGeometry = Pick<Sprite, 'name' | 'sourceWidth' | 'sourceHeight' | 'left' | 'top'>
    & { pixels: Pick<Bitmap, 'width' | 'height'> };

function dictionary(value: PlistValue | undefined): Dict {
    if (!value || typeof value !== 'object' || Array.isArray(value) || Buffer.isBuffer(value) || value instanceof Date) {
        throw new Error('图集 plist 的字典无效。');
    }
    return value as Dict;
}

export async function readDescription(data: Buffer) {
    // This release's CommonJS entry requires an ESM-only plist package.
    // Load the ESM entry explicitly; avoid the optional sharp-based extraction entry.
    const { parseAtlas, parsePlist, frameRegion } = await import('@jeansoft/cocos-atlas-tool');
    const xml = data.toString('utf8');
    const raw = dictionary(parsePlist(xml));
    const atlas = parseAtlas(xml);
    const format = atlas.metadata.format;
    if ((format !== 2 && format !== 3) || !atlas.frames.length) {
        throw new Error('只支持有子图的 Cocos plist 格式 2 和 3。');
    }
    const textureName = fileName(atlas.metadata.textureFileName || atlas.metadata.realTextureFileName || '');
    if (!/\.png$/i.test(textureName)) throw new Error('图集贴图必须为 PNG。');
    const records = dictionary(raw.frames);
    const metadata = dictionary(raw.metadata);
    return { atlas, textureName, records, metadata, format: format as Format, frameRegion };
}

export function decodePng(data: Buffer): Bitmap {
    if (data.length < 24 || data.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') {
        throw new Error('输入不是有效的 PNG。');
    }
    checkCanvas(data.readUInt32BE(16), data.readUInt32BE(20));
    return PNG.sync.read(data);
}

function checkCanvas(width: number, height: number): void {
    if (![width, height].every(n => Number.isSafeInteger(n) && n > 0 && n <= MAX_DECODE_SIDE)) {
        throw new Error(`不支持的 PNG 尺寸：${width} × ${height}`);
    }
}

function bitmap(width: number, height: number): Bitmap {
    return { width, height, data: Buffer.alloc(width * height * 4) };
}

function encodePng(image: Bitmap): Buffer {
    const png = new PNG({ width: image.width, height: image.height });
    png.data = image.data;
    return PNG.sync.write(png);
}

function checkPlacement(sprite: Sprite): void {
    const { left, top, sourceWidth, sourceHeight, pixels } = sprite;
    if (!Number.isInteger(left) || !Number.isInteger(top) || left < 0 || top < 0
        || left + pixels.width > sourceWidth || top + pixels.height > sourceHeight) {
        throw new Error(`子图裁切偏移超出原始画布：${sprite.name}`);
    }
}

export function restoreCanvas(sprite: Sprite): Bitmap {
    checkPlacement(sprite);
    const { sourceWidth, sourceHeight, left, top, pixels } = sprite;
    if (pixels.width === sourceWidth && pixels.height === sourceHeight) return pixels;
    const canvas = bitmap(sourceWidth, sourceHeight);
    for (let y = 0; y < pixels.height; y++) {
        pixels.data.copy(canvas.data, ((y + top) * sourceWidth + left) * 4,
            y * pixels.width * 4, (y + 1) * pixels.width * 4);
    }
    return canvas;
}

export function restoreSprite(sprite: Sprite): Buffer {
    return encodePng(restoreCanvas(sprite));
}

export function extractSprites(description: Awaited<ReturnType<typeof readDescription>>, png: Buffer, frameName?: string | readonly string[]): Sprite[] {
    const sheet = decodePng(png);
    const { size } = description.atlas.metadata;
    if (size.width !== sheet.width || size.height !== sheet.height) {
        throw new Error('plist 记录的贴图尺寸与 PNG 不一致。');
    }
    const names = frameName === undefined ? undefined : new Set(typeof frameName === 'string' ? [frameName] : frameName);
    const frames = !names ? description.atlas.frames
        : description.atlas.frames.filter(frame => names.has(frameStem(frame.name)));
    const sprites = frames.map(frame => extractFrame(description, sheet, frame));
    assertUnique(sprites);
    return sprites;
}

function extractFrame(description: Awaited<ReturnType<typeof readDescription>>, sheet: Bitmap, frame: AtlasFrame): Sprite {
    const name = fileName(frame.name);
    const raw = dictionary(description.records[name]);
    // Polygon-packed frames can share space inside bounding boxes; simple rectangle copies
    // would pick up neighboring pixels. Reject them instead of silently damaging an atlas.
    if (['triangles', 'vertices', 'verticesUV'].some(key => Object.hasOwn(raw, key))) {
        throw new Error(`暂不支持多边形图集子图：${name}`);
    }
    const { width, height } = frame.trimmedSize;
    const { width: sourceWidth, height: sourceHeight } = frame.sourceSize;
    checkCanvas(sourceWidth, sourceHeight);
    const rect = description.frameRegion(frame);
    if (![rect.x, rect.y, rect.width, rect.height].every(Number.isSafeInteger)
        || rect.x < 0 || rect.y < 0 || rect.width <= 0 || rect.height <= 0
        || rect.x + rect.width > sheet.width || rect.y + rect.height > sheet.height) {
        throw new Error(`子图矩形超出贴图：${name}`);
    }
    // Cocos offsets point from the original center to the trim center, with Y up.
    const left = (sourceWidth - width) / 2 + frame.offset.x;
    const top = (sourceHeight - height) / 2 - frame.offset.y;
    const extra = { ...raw };
    for (const key of ['frame', 'offset', 'rotated', 'sourceColorRect', 'sourceSize',
        'textureRect', 'spriteOffset', 'textureRotated', 'spriteSize', 'spriteSourceSize']) delete extra[key];
    const sprite = { name, pixels: bitmap(width, height), sourceWidth, sourceHeight, left, top, extra };
    checkPlacement(sprite);
    if (!frame.rotated) {
        const rowBytes = width * 4;
        for (let y = 0; y < height; y++) {
            const start = ((rect.y + y) * sheet.width + rect.x) * 4;
            sheet.data.copy(sprite.pixels.data, y * rowBytes, start, start + rowBytes);
        }
        return sprite;
    }
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            // Plist sizes are upright; a rotated frame is stored 90° clockwise on the sheet.
            const fromX = rect.x + height - 1 - y;
            const fromY = rect.y + x;
            const at = (fromY * sheet.width + fromX) * 4;
            sheet.data.copy(sprite.pixels.data, (y * width + x) * 4, at, at + 4);
        }
    }
    return sprite;
}

/** Trim only alpha=0; retain the original canvas and integer placement. */
export function prepareSprite(name: string, png: Buffer, trim = true): Sprite {
    fileName(name);
    const source = decodePng(png);
    if (!trim) return { name, pixels: source, sourceWidth: source.width, sourceHeight: source.height, left: 0, top: 0 };
    let left = source.width, top = source.height, right = -1, bottom = -1;
    for (let y = 0; y < source.height; y++) {
        for (let x = 0; x < source.width; x++) {
            if (source.data[(y * source.width + x) * 4 + 3] === 0) continue;
            left = Math.min(left, x); right = Math.max(right, x);
            top = Math.min(top, y); bottom = Math.max(bottom, y);
        }
    }
    // A fully transparent sprite still needs a valid texture rectangle.
    if (right < 0) left = top = right = bottom = 0;
    const pixels = bitmap(right - left + 1, bottom - top + 1);
    for (let y = 0; y < pixels.height; y++) {
        const start = ((top + y) * source.width + left) * 4;
        source.data.copy(pixels.data, y * pixels.width * 4, start, start + pixels.width * 4);
    }
    return { name, pixels, sourceWidth: source.width, sourceHeight: source.height, left, top };
}

export function assertUnique(sprites: readonly Sprite[]): void {
    const names = new Set<string>();
    for (const sprite of sprites) {
        const key = nameKey(frameStem(sprite.name));
        // Cocos derives the subasset name from the filename without the extension.
        if (!key || names.has(key)) throw new Error(`重复的 SpriteFrame 名称：${sprite.name}`);
        names.add(key);
    }
}

export async function packSprites(
    sprites: readonly Sprite[],
    textureName: string,
    previous?: Pick<Awaited<ReturnType<typeof readDescription>>, 'format' | 'metadata'>,
): Promise<{ plist: Buffer; png: Buffer }> {
    assertUnique(sprites);
    if (!sprites.length) throw new Error('图集至少需要一张子图。');
    const margin = 2 * (PADDING + EXTRUDE);
    let area = 0;
    for (const sprite of sprites) {
        const width = sprite.pixels.width + margin;
        const height = sprite.pixels.height + margin;
        if (width > MAX_ATLAS_SIDE || height > MAX_ATLAS_SIDE) {
            throw new Error(`子图加上留边后超出 ${MAX_ATLAS_SIDE} 像素：${sprite.name}`);
        }
        area += width * height;
    }
    if (area > MAX_ATLAS_SIDE ** 2) throw new Error(`子图面积超出单页图集限制：${MAX_ATLAS_SIDE} × ${MAX_ATLAS_SIDE}。`);
    const sheet = await composeAtlas(sprites, MAX_ATLAS_SIDE, PADDING, EXTRUDE) ?? await packLegacy(sprites);
    const format = previous?.format ?? 3;
    const entries = Object.fromEntries(sprites.map((sprite, i) => {
        const { x, y, width: w, height: h } = sheet.positions[i];
        if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y) || w !== sprite.pixels.width || h !== sprite.pixels.height
            || x < 0 || y < 0 || x + w > sheet.width || y + h > sheet.height) throw new Error(`打包器没有正确输出子图：${sprite.name}`);
        const { left, top, sourceWidth, sourceHeight } = sprite;
        const offset = `{${left - (sourceWidth - w) / 2},${(sourceHeight - h) / 2 - top}}`;
        const source = `{${sourceWidth},${sourceHeight}}`;
        const rect = `{{${x},${y}},{${w},${h}}}`;
        return [sprite.name, format === 2
            ? { ...sprite.extra, frame: rect, offset, rotated: false, sourceColorRect: `{{${left},${top}},{${w},${h}}}`, sourceSize: source }
            : { aliases: [], ...sprite.extra, textureRect: rect, textureRotated: false, spriteOffset: offset, spriteSize: `{${w},${h}}`, spriteSourceSize: source }];
    }));
    const { build } = await import('plist');
    const metadata: Dict = { ...previous?.metadata, format, pixelFormat: 'RGBA8888', premultiplyAlpha: false,
        size: `{${sheet.width},${sheet.height}}`, textureFileName: textureName, realTextureFileName: textureName };
    delete metadata.smartupdate; // TexturePacker's hash no longer describes the files.
    return { png: sheet.png, plist: Buffer.from(build({ frames: entries, metadata })) };
}

async function packLegacy(sprites: readonly Sprite[]) {
    // Retain the previous packing heuristic when MaxRectsPacker cannot fit a single sheet.
    // Stable ASCII keys keep filenames out of the upstream exporter template.
    const inputs = sprites.map((s, i) => ({ path: `frame_${i}.png`, contents: encodePng(s.pixels) }));
    const { packAsync } = await import('free-tex-packer-core');
    const packed = await packAsync(inputs, {
        textureName: 'atlas', exporter: { fileExt: 'json', content:
            '{"frames":{ {{#rects}}"{{name}}":[{{frame.x}},{{frame.y}},{{frame.w}},{{frame.h}}]{{^last}},{{/last}}{{/rects}} }}' },
        width: MAX_ATLAS_SIDE, height: MAX_ATLAS_SIDE, allowRotation: false, allowTrim: false,
        detectIdentical: false, padding: PADDING, extrude: EXTRUDE, prependFolderName: false,
    });
    const png = packed.find(f => f.name === 'atlas.png')?.buffer;
    const layout = packed.find(f => f.name === 'atlas.json')?.buffer;
    if (!png || !layout || packed.length !== 2) throw new Error(`子图无法放进一张 ${MAX_ATLAS_SIDE} × ${MAX_ATLAS_SIDE} 图集。`);
    const sheet = decodePng(png);
    if (sheet.width > MAX_ATLAS_SIDE || sheet.height > MAX_ATLAS_SIDE) throw new Error('图集超出尺寸限制。');
    const { frames } = JSON.parse(layout.toString()) as { frames: Record<string, number[]> };
    const positions = inputs.map(({ path }) => {
        const [x, y, width, height] = frames[path] ?? [];
        return { x, y, width, height };
    });
    return { png, width: sheet.width, height: sheet.height, positions };
}
