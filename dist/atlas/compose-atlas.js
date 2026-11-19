"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.composeAtlas = composeAtlas;
const maxrects_packer_1 = require("maxrects-packer");
/** Pack pixels already in RGBA form. Only the finished sheet is encoded as PNG. */
async function composeAtlas(sprites, limit, padding, extrude) {
    const border = padding + extrude;
    const packer = new maxrects_packer_1.MaxRectsPacker(limit, limit, 0, { smart: true, pot: false, square: false, allowRotation: false });
    const rectangles = sprites.map(({ pixels }, index) => {
        const rect = new maxrects_packer_1.Rectangle(pixels.width + border * 2, pixels.height + border * 2);
        rect.data = index;
        return rect;
    });
    packer.addArray(rectangles);
    if (packer.bins.length !== 1 || packer.bins[0].rects.length !== sprites.length)
        return null;
    const { width, height } = packer.bins[0];
    if (width > limit || height > limit)
        return null;
    const positions = [];
    const rgba = Buffer.alloc(width * height * 4);
    for (const { x, y, data: index } of rectangles) {
        const { pixels } = sprites[index];
        const position = { x: x + border, y: y + border, width: pixels.width, height: pixels.height };
        positions[index] = position;
        blit(rgba, width, pixels.data, position, extrude);
    }
    const { default: sharp } = await import('sharp');
    const png = await sharp(rgba, { raw: { width, height, channels: 4 } })
        .png({ compressionLevel: 4, adaptiveFiltering: true }).toBuffer();
    return { png, width, height, positions };
}
function blit(sheet, stride, pixels, { x, y, width, height }, extrude) {
    const rowBytes = width * 4;
    for (let row = -extrude; row < height + extrude; row++) {
        const input = Math.min(height - 1, Math.max(0, row)) * rowBytes;
        const output = ((y + row) * stride + x) * 4;
        pixels.copy(sheet, output, input, input + rowBytes);
        for (let pad = 1; pad <= extrude; pad++) {
            pixels.copy(sheet, output - pad * 4, input, input + 4);
            pixels.copy(sheet, output + rowBytes + (pad - 1) * 4, input + rowBytes - 4, input + rowBytes);
        }
    }
}
