const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { test } = require('node:test');
const { PNG } = require('pngjs');
const codec = require('../dist/atlas/codec');
const files = require('../dist/atlas/files');

function matchBitmap(actual, expected) {
    assert.equal(actual.width, expected.width);
    assert.equal(actual.height, expected.height);
    for (let i = 0; i < actual.data.length; i += 4) {
        assert.equal(actual.data[i + 3], expected.data[i + 3], `alpha at pixel ${i / 4}`);
        if (expected.data[i + 3] !== 0 && actual.data.readUInt32LE(i) !== expected.data.readUInt32LE(i)) {
            assert.fail(`visible RGBA different at pixel ${i / 4}`);
        }
    }
}

test('generated PNGs survive pack and split without color or alpha changes', async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'atlas-workbench-roundtrip-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const originals = new Map();
    for (let index = 0; index < 53; index++) {
        const image = new PNG({ width: 12 + index % 9, height: 14 + index % 11 });
        for (let y = 2; y < image.height - 3; y++) {
            for (let x = 1; x < image.width - 2; x++) {
                const at = (y * image.width + x) * 4;
                image.data.set([(index * 37 + x) % 256, (index * 19 + y) % 256, (x * y) % 256, 1 + (index + x + y) % 255], at);
            }
        }
        if (index === 0) image.data.fill(0);
        const name = `sprite_${index}.png`;
        originals.set(name, image);
        await fs.writeFile(path.join(dir, name), PNG.sync.write(image));
    }
    const inputs = [...originals.keys()].map(name => path.join(dir, name));
    const packed = await codec.packSprites(await files.loadPngInputs(inputs), '九宫格 & atlas.png');
    const desc = await codec.readDescription(packed.plist);
    assert.equal(desc.format, 3);
    assert.equal(desc.textureName, '九宫格 & atlas.png');
    const extracted = new Map(codec.extractSprites(desc, packed.png).map(sprite => [sprite.name, sprite]));
    assert.equal(extracted.size, originals.size);
    for (const name of originals.keys()) {
        const actual = codec.decodePng(codec.restoreSprite(extracted.get(name)));
        matchBitmap(actual, originals.get(name));
    }
});

test('direct atlas composition copies each edge pixel and keeps the outer padding transparent', async () => {
    const colors = [0x40FF1122, 0x8002FF33, 0xC01223FF, 0xFF556677];
    const data = Buffer.alloc(16);
    colors.forEach((color, i) => data.writeUInt32LE(color, i * 4));
    const packed = await codec.packSprites([{ name: 'edge.png', pixels: { width: 2, height: 2, data },
        sourceWidth: 2, sourceHeight: 2, left: 0, top: 0 }], 'test.png');
    const desc = await codec.readDescription(packed.plist);
    const { x, y } = desc.frameRegion(desc.atlas.frames[0]);
    const sheet = codec.decodePng(packed.png);
    const pixel = (dx, dy) => sheet.data.readUInt32LE(((y + dy) * sheet.width + x + dx) * 4);
    for (let dy = -1; dy <= 2; dy++) {
        for (let dx = -1; dx <= 2; dx++) {
            assert.equal(pixel(dx, dy), colors[Number(dy > 0) * 2 + Number(dx > 0)]);
        }
    }
    for (const [dx, dy] of [[-2, 0], [0, -2], [3, 0], [0, 3]]) assert.equal(pixel(dx, dy), 0);
});

for (const format of [2, 3]) {
    test(`format ${format} restores a rotated, trimmed sprite to its original canvas`, async () => {
        const { build } = await import('plist');
        const [w, h] = [4, 7], [left, top] = [2, 3], [x, y] = [3, 2];
        const source = new PNG({ width: 13, height: 15 });
        const sheet = new PNG({ width: 16, height: 12 });
        // Construct the clockwise-rotated patch independently from the codec.
        for (let row = 0; row < h; row++) {
            for (let col = 0; col < w; col++) {
                const rgba = [17 + row, 35 + col, row * 19 + col, 31 + row * 23 + col];
                source.data.set(rgba, ((top + row) * 13 + left + col) * 4);
                sheet.data.set(rgba, ((y + col) * 16 + x + h - row - 1) * 4);
            }
        }
        const offset = `{${left - (13 - w) / 2},${(15 - h) / 2 - top}}`;
        const rect = `{{${x},${y}},{${w},${h}}}`;
        const frame = format === 2
            ? { frame: rect, offset, rotated: true, sourceColorRect: '{{2,3},{4,7}}', sourceSize: '{13,15}' }
            : { aliases: [], textureRect: rect, textureRotated: true, spriteOffset: offset,
                spriteSize: '{4,7}', spriteSourceSize: '{13,15}' };
        const plist = Buffer.from(build({ frames: { 'rotated.png': frame }, metadata: {
            format, size: '{16,12}', textureFileName: 'rotated.png', realTextureFileName: 'rotated.png',
        } }));
        const description = await codec.readDescription(plist);
        const [sprite] = codec.extractSprites(description, PNG.sync.write(sheet));
        assert.deepEqual([sprite.left, sprite.top], [left, top]);
        assert.deepEqual([sprite.pixels.width, sprite.pixels.height], [w, h]);
        const restored = codec.decodePng(codec.restoreSprite(sprite));
        matchBitmap(restored, source);
        const packed = await codec.packSprites([sprite], 'rotated.png', description);
        const desc = await codec.readDescription(packed.plist);
        assert.equal(desc.format, format);
        const [again] = codec.extractSprites(desc, packed.png);
        assert.equal(again.name, 'rotated.png');
        assert.deepEqual([again.left, again.top], [left, top]);
        matchBitmap(codec.decodePng(codec.restoreSprite(again)), restored);
    });
}

test('failed import rolls back the original pair and split leaves existing exports untouched', async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'atlas-workbench-test-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const png = new PNG({ width: 5, height: 6 });
    png.data.set([42, 129, 227, 64], (3 * 5 + 2) * 4);
    const sprite = codec.prepareSprite('test.png', PNG.sync.write(png));
    const plistPath = path.join(dir, 'temp.plist');
    await files.writeAtlas(plistPath, [sprite], dir);
    const old = await files.readAtlas(plistPath);
    await assert.rejects(files.writeAtlas(plistPath, [{ ...sprite, name: 'changed.png' }], dir, old,
        async () => { throw new Error('simulated importer failure'); }), /simulated importer failure/);
    assert.deepEqual(await fs.readFile(plistPath), old.plist);
    assert.deepEqual(await fs.readFile(old.pngPath), old.png);
    const output = path.join(dir, 'split');
    await fs.mkdir(output);
    await fs.writeFile(path.join(output, 'keep.txt'), 'untouched');
    await files.exportSprites(old.sprites, output, dir);
    matchBitmap(codec.decodePng(await fs.readFile(path.join(output, 'test.png'))), png);
    const exported = path.join(output, 'test.png');
    await fs.writeFile(exported, 'keep my edited copy');
    assert.equal(await files.exportSprites(old.sprites, output, dir, async names => {
        assert.deepEqual(names, ['test.png']); return false;
    }), false);
    assert.equal(await fs.readFile(exported, 'utf8'), 'keep my edited copy');
    assert.equal(await files.exportSprites(old.sprites, output, dir, async () => true), true);
    matchBitmap(codec.decodePng(await fs.readFile(exported)), png);
    assert.equal(await fs.readFile(path.join(output, 'keep.txt'), 'utf8'), 'untouched');
});

test('menu operations create, add, split and remove through the editor interface', async t => {
    const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'atlas-workbench-editor-test-')));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    t.after(() => { delete global.Editor; });
    const assets = path.join(dir, 'assets');
    await fs.mkdir(assets);
    const destination = path.join(assets, 'destination');
    await fs.mkdir(destination);
    const source = path.join(assets, 'source.png');
    const extra = path.join(dir, 'extra.png');
    const plistPath = path.join(assets, 'work.plist');
    const pngPath = path.join(assets, 'work.png');
    const png = new PNG({ width: 8, height: 9 });
    png.data.set([215, 19, 65, 132], 76);
    await fs.writeFile(source, PNG.sync.write(png));
    await fs.writeFile(extra, PNG.sync.write(png));
    const img = { uuid: 'source', url: 'db://assets/source.png', importer: 'image', file: source };
    const atlas = { uuid: 'atlas', url: 'db://assets/work.plist', importer: 'sprite-atlas', file: plistPath };
    const sub = { uuid: 'atlas@extra', url: 'db://assets/work.plist/extra', importer: 'sprite-frame' };
    const other = { uuid: 'other@source', url: 'db://assets/other.plist/source', importer: 'sprite-frame' };
    const folder = { uuid: 'destination', url: 'db://assets/destination', file: destination, isDirectory: true };
    const records = { source: img, atlas, destination: folder, [sub.uuid]: sub, [other.uuid]: other };
    let selected = [img.uuid];
    let response = 1;
    let directoryDialog;
    let opened;
    let meta;
    const profile = new Map();
    const errors = [];
    const confirms = [];
    const notices = [];
    const broadcasts = [];
    const refreshed = [];
    const { methods } = require('../dist/main');
    const { onAssetMenu } = require('../dist/assets-menu');
    const manifest = require('../package.json');
    global.Editor = {
        Project: { path: dir },
        I18n: { t: key => key },
        Task: { addNotice: notice => notices.push(notice) },
        Selection: { getSelected: () => selected },
        Profile: {
            getConfig: async (_, key, scope) => profile.get(`${scope}/${key}`),
            setConfig: async (_, key, value, scope) => { profile.set(`${scope}/${key}`, value); },
        },
        Dialog: {
            error: async (_, opts) => errors.push(opts.detail),
            warn: async (title, opts) => { confirms.push([title, opts.detail]); return { response }; },
            select: async options => options.type === 'directory' ? directoryDialog : { canceled: false, filePaths: [extra] },
        },
        Panel: { open: async (...args) => { opened = args; return true; } },
        Message: {
            broadcast: (...args) => broadcasts.push(args),
            async request(pkg, message, ...args) {
                const [id] = args;
                if (pkg === manifest.name) return methods[manifest.contributions.messages[message].methods[0]](...args);
                if (message === 'query-asset-info') return records[id] ?? null;
                if (message === 'query-asset-meta') return id === pngPath ? { uuid: 'texture' } : meta;
                if (message === 'refresh-asset') {
                    refreshed.push(id);
                    if (id !== plistPath) return;
                    const result = await files.readAtlas(id);
                    meta = { uuid: atlas.uuid, subMetas: Object.fromEntries(result.sprites.map(s => {
                        const name = path.parse(s.name).name;
                        const { sourceWidth, sourceHeight, pixels, left, top } = s;
                        return [name, { uuid: `atlas@${name}`, name, importer: 'sprite-frame', userData: {
                            borderLeft: 1, rawWidth: sourceWidth, rawHeight: sourceHeight,
                            width: pixels.width, height: pixels.height, offsetX: left - (sourceWidth - pixels.width) / 2,
                            offsetY: (sourceHeight - pixels.height) / 2 - top,
                        } }];
                    })) };
                }
            },
        },
    };
    assert.deepEqual(onAssetMenu(img).filter(item => item.visible !== false).map(item => item.enabled), [true, false, false, false]);
    assert.equal(await onAssetMenu(img)[0].click(), true);
    assert.deepEqual(opened, ['atlas-workbench.create']);
    const createRequest = methods.getCreateRequest();
    assert.deepEqual([createRequest.uuid, createRequest.selection, createRequest.convert, createRequest.defaultName],
        [img.uuid, [img.uuid], false, 'assets']);
    assert.equal(await methods.createAtlas('work', createRequest.uuid, createRequest.selection), true, errors.at(-1));
    assert.equal(await onAssetMenu(atlas)[1].click(), true, errors.at(-1));
    assert.deepEqual(Object.keys(meta.subMetas), ['source', 'extra']);
    assert.equal(await methods.splitFrame(sub.uuid), true, errors.at(-1));
    assert.deepEqual(await fs.readdir(path.join(assets, 'work')), ['extra.png']);
    matchBitmap(codec.decodePng(await fs.readFile(path.join(assets, 'work', 'extra.png'))), png);
    assert.equal(await methods.splitFrame(sub.uuid, folder.uuid), true, errors.at(-1));
    assert.deepEqual(await fs.readdir(destination), ['extra.png']);
    matchBitmap(codec.decodePng(await fs.readFile(path.join(destination, 'extra.png'))), png);
    const exported = path.join(destination, 'extra.png');
    const firstWrite = await fs.stat(exported);
    assert.equal(await methods.splitFrame(sub.uuid, folder.uuid), true, errors.at(-1));
    assert.equal((await fs.stat(exported)).mtimeMs, firstWrite.mtimeMs);
    assert.equal(notices.length, 2);
    assert.equal(notices[1].message, path.join('assets', 'destination', 'extra.png'));

    const selectedBroadcast = manifest.contributions.messages['selection:select'].methods[0];
    await methods[selectedBroadcast]('asset', atlas.uuid);
    const choice = { uuid: atlas.uuid, label: 'assets/work.plist' };
    assert.deepEqual(broadcasts.pop(), ['atlas-workbench:drag-target-changed', choice]);
    await methods[selectedBroadcast]('asset', sub.uuid);
    assert.deepEqual(await methods.getDragSettings(), { atlas: choice, directory: '' });
    assert.equal(await methods.openDrag(), true);
    assert.deepEqual(opened, ['atlas-workbench.drag']);
    assert.deepEqual(await methods.getDragSettings(), { atlas: choice, directory: '' });

    const externalDirectory = path.join(dir, 'custom output');
    await fs.mkdir(externalDirectory);
    directoryDialog = { canceled: false, filePaths: [externalDirectory] };
    const chosenDirectory = await methods.chooseExportDirectory();
    assert.equal(chosenDirectory, await fs.realpath(externalDirectory));
    directoryDialog = { canceled: true, filePaths: [] };
    assert.equal(await methods.chooseExportDirectory(), null);
    assert.deepEqual(await methods.getDragSettings(), { atlas: choice, directory: chosenDirectory });
    assert.equal(await methods.exportPanelFrame(sub.uuid), true, errors.at(-1));
    assert.deepEqual(await fs.readdir(externalDirectory), ['extra.png']);
    matchBitmap(codec.decodePng(await fs.readFile(path.join(externalDirectory, 'extra.png'))), png);
    assert.ok(!refreshed.includes(chosenDirectory));

    const setDroppedDirectory = (paths, ids) => Editor.Message.request(
        manifest.name, 'set-dropped-export-directory', paths, ids,
    );
    assert.equal(await setDroppedDirectory([externalDirectory], []), chosenDirectory);
    assert.equal(await setDroppedDirectory([path.join(externalDirectory, 'extra.png')], []), chosenDirectory);
    assert.equal(await setDroppedDirectory([], [img.uuid]), await fs.realpath(assets));
    const droppedProjectDirectory = await setDroppedDirectory([], [folder.uuid]);
    assert.equal(droppedProjectDirectory, await fs.realpath(destination));
    await assert.rejects(setDroppedDirectory([extra, externalDirectory], []), /dropOneDirectoryItem/);
    await assert.rejects(setDroppedDirectory([path.join(dir, 'missing')], []), /dropInvalidDirectory/);
    assert.equal((await methods.getDragSettings()).directory, droppedProjectDirectory);
    assert.equal(await methods.exportPanelFrame(sub.uuid), true, errors.at(-1));
    assert.equal(refreshed.at(-1), droppedProjectDirectory);

    directoryDialog = { canceled: false, filePaths: [destination] };
    const chosenProjectDirectory = await methods.chooseExportDirectory();
    assert.equal(await methods.exportPanelFrame(sub.uuid), true, errors.at(-1));
    assert.equal(refreshed.at(-1), chosenProjectDirectory);
    await methods.resetExportDirectory();
    assert.equal((await methods.getDragSettings()).directory, '');

    const { stageSpriteDragFiles } = require('../dist/editor/drag-file');
    const second = { ...sub, uuid: 'atlas@source', url: 'db://assets/work.plist/source' };
    records[second.uuid] = second;
    const batch = [sub.uuid, second.uuid];
    assert.equal(await methods.splitFrame(batch, folder.uuid), true, errors.at(-1));
    assert.deepEqual((await fs.readdir(destination)).sort(), ['extra.png', 'source.png']);
    const [dragFile, secondFile] = await stageSpriteDragFiles(batch);
    assert.equal(path.basename(secondFile), 'source.png');
    matchBitmap(codec.decodePng(await fs.readFile(secondFile)), png);
    assert.equal(path.basename(dragFile), 'extra.png');
    assert.ok(dragFile.startsWith(path.join(dir, 'temp', 'atlas-workbench', 'drag-file-')));
    matchBitmap(codec.decodePng(await fs.readFile(dragFile)), png);
    assert.equal(await onAssetMenu(atlas)[3].click(), true, errors.at(-1));
    assert.deepEqual((await fs.readdir(path.join(assets, 'work'))).sort(), ['extra.png', 'source.png']);
    selected = [sub.uuid, other.uuid];
    assert.equal(await onAssetMenu(sub)[2].click(), false);
    assert.match(errors.pop(), /同一张图集/);
    selected = [sub.uuid]; response = 0;
    assert.equal(await onAssetMenu(sub)[2].click(), false);
    assert.deepEqual((await files.readAtlas(plistPath)).sprites.map(s => s.name), ['source.png', 'extra.png']);
    response = 1;
    assert.equal(await onAssetMenu(sub)[2].click(), true, errors.at(-1));
    assert.deepEqual(Object.keys(meta.subMetas), ['source']);
    assert.equal(meta.subMetas.source.uuid, 'atlas@source');
    const extensionless = await files.readAtlas(plistPath);
    await files.writeAtlas(plistPath, [{ ...extensionless.sprites[0], name: 'source' }], dir, extensionless);
    await Editor.Message.request('asset-db', 'refresh-asset', plistPath);
    const diskFolder = path.join(dir, 'incoming');
    await fs.mkdir(path.join(diskFolder, 'nested'), { recursive: true });
    await fs.copyFile(extra, path.join(diskFolder, 'extra.png'));
    const replacement = PNG.sync.read(await fs.readFile(source));
    replacement.data[76] = 37;
    await fs.writeFile(path.join(diskFolder, 'source.png'), PNG.sync.write(replacement));
    await fs.copyFile(extra, path.join(diskFolder, 'nested', 'ignored.png'));
    await fs.writeFile(path.join(diskFolder, 'ignore.txt'), 'ignore');
    const before = await fs.readFile(plistPath);
    // A cancelled confirmation reads filenames only, even when a source PNG is unreadable as an image.
    await fs.writeFile(path.join(diskFolder, 'extra.png'), 'not PNG data');
    response = 0;
    assert.equal(await methods.addDropped(atlas.uuid, [diskFolder]), false);
    assert.deepEqual(await fs.readFile(plistPath), before);
    assert.match(confirms.at(-1)[1], /dropAdd extra\.png/);
    assert.match(confirms.at(-1)[1], /dropReplace source\.png/);
    assert.doesNotMatch(confirms.at(-1)[1], /ignored|ignore\.txt/);
    await fs.copyFile(extra, path.join(diskFolder, 'extra.png'));
    response = 1;
    assert.equal(await methods.addDropped(atlas.uuid, [diskFolder]), true, errors.at(-1));
    assert.deepEqual(Object.keys(meta.subMetas), ['source', 'extra']);
    assert.equal(meta.subMetas.source.uuid, 'atlas@source');
    const updated = await files.readAtlas(plistPath, 'source');
    assert.equal(updated.sprites[0].name, 'source');
    matchBitmap(codec.decodePng(codec.restoreSprite(updated.sprites[0])), replacement);
    assert.deepEqual(errors, []);
});

test('conversion verifies prefab and scene references before deleting PNGs and restores all files on failure', async t => {
    const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'atlas-workbench-convert-')));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    t.after(() => { delete global.Editor; });
    const assets = path.join(dir, 'assets');
    await fs.mkdir(assets);
    const { methods } = require('../dist/main');
    const { onAssetMenu } = require('../dist/assets-menu');
    const { uuidSpellings } = require('../dist/editor/reference-migration');
    const manifest = require('../package.json');
    const ids = ['fc991dd7-0033-4b80-9d41-c8a86a702e59', 'baef5038-6857-4e5f-8825-d0dfd38b618d'];
    const oldFrames = ids.map(id => `${id}@f9941`);
    const [compact, compactLong] = uuidSpellings(oldFrames[0]).slice(1);
    assert.equal(compact, 'fcmR3XADNLgJ1ByKhqcC5Z@f9941');
    const atlasId = '5f247202-c9b7-4127-bc51-738c08cec077';
    const sourcePaths = ids.map((_, index) => path.join(assets, `item${index}.png`));
    const plist = path.join(assets, 'packed.plist');
    const texture = path.join(assets, 'packed.png');
    const bitmap = new PNG({ width: 8, height: 8 });
    bitmap.data.fill(255);
    const png = PNG.sync.write(bitmap);
    const record = (uuid, file, importer, name = path.basename(file)) =>
        ({ uuid, file, importer, url: `db://assets/${name}` });
    const originals = ids.map((id, index) => ({
        asset: record(id, sourcePaths[index], 'image'),
        meta: JSON.stringify({ uuid: id, subMetas: {
            texture: { uuid: `${id}@6c48a`, importer: 'texture' },
            frame: { uuid: oldFrames[index], importer: 'sprite-frame', userData: { borderLeft: index + 1, pivotX: 0.25 } },
        } }),
    }));
    for (const { asset, meta } of originals) {
        await fs.writeFile(asset.file, png);
        await fs.writeFile(`${asset.file}.meta`, meta);
    }
    const owners = [record('prefab-id', path.join(assets, 'node.prefab'), 'prefab'), record('scene-id', path.join(assets, 'level.scene'), 'scene')];
    const reference = uuid => ({ __uuid__: uuid, __expectedType__: 'cc.SpriteFrame' });
    const prefab = Buffer.from(JSON.stringify([{ _spriteFrame: reference(compact), _second: reference(oldFrames[1]) }], null, 2) + '\r\n');
    const scene = Buffer.from(JSON.stringify([{ frame: reference(compactLong) }, { frame: reference(oldFrames[0]) }]));
    await fs.writeFile(owners[0].file, prefab);
    await fs.writeFile(owners[1].file, scene);
    const known = new Map(owners.flatMap(owner => [[owner.uuid, owner], [owner.file, owner]]));
    let imported;
    let approved = false;
    let failVerification = false;
    let simulateFailedDeletion = false;
    let registration = 'ready';
    let parentQueries = 0;
    let saves = 0;
    let imports = 0;
    let childQueries = 0;
    let opened;
    const errors = [];
    let tabs = [];
    const actualDependencies = async file => [...(await fs.readFile(file, 'utf8')).matchAll(/"__uuid__"\s*:\s*"([^"]+)"/g)]
        .map(([, value]) => value === compact || value === compactLong ? oldFrames[0] : value);
    global.Editor = {
        Project: { path: dir }, I18n: { t: key => key },
        Selection: { getSelected: () => ids },
        Panel: { open: async (...args) => { opened = args; return true; } },
        Dialog: { error: async (_, info) => errors.push(info.detail), warn: async () => ({ response: Number(approved) }) },
        Message: {
            broadcast() {},
            async request(pkg, message, ...args) {
                const [id, data] = args;
                if (pkg === manifest.name) return methods[manifest.contributions.messages[message].methods[0]](...args);
                if (pkg === 'scene') return message === 'query-dirty' ? false : tabs;
                if (message === 'query-asset-info') {
                    if (known.has(id)) return known.get(id);
                    const old = originals.find(source => id.startsWith(source.asset.uuid));
                    if (old && (simulateFailedDeletion || await files.readOptional(old.asset.file))) return old.asset;
                    if (id.startsWith(atlasId + '@')) childQueries++;
                    if (id !== atlasId) return null;
                    parentQueries++;
                    if (registration === 'error') throw new Error('AssetDB unavailable');
                    if (registration === 'delayed' && parentQueries === 1) return null;
                    const subAssets = Object.fromEntries(Object.values(imported.subMetas).map(frame =>
                        [frame.uuid.split('@')[1], { uuid: frame.uuid, importer: frame.importer }]));
                    if (registration === 'delayed' && parentQueries === 2) delete subAssets.a0001;
                    if (registration === 'invalid') {
                        subAssets.a0000.uuid = 'another-atlas@a0000';
                        subAssets.a0001.importer = 'texture';
                    }
                    return { ...record(id, plist, 'sprite-atlas'), subAssets };
                }
                if (message === 'query-asset-meta') {
                    if (sourcePaths.includes(id)) return JSON.parse(await fs.readFile(`${id}.meta`, 'utf8'));
                    return structuredClone(imported);
                }
                if (message === 'delete-asset') {
                    for (const owner of owners) {
                        assert.ok((await actualDependencies(owner.file)).every(id => id.startsWith(atlasId)));
                    }
                    const { asset } = originals.find(source => source.asset.uuid === id);
                    await fs.unlink(asset.file);
                    await fs.unlink(`${asset.file}.meta`);
                    return asset;
                }
                if (message === 'query-asset-users') {
                    const result = [];
                    for (const owner of owners) if ((await actualDependencies(owner.file)).includes(id)) result.push(owner.uuid);
                    return result;
                }
                if (message === 'query-asset-dependencies') return failVerification ? [] : actualDependencies(known.get(id).file);
                if (message === 'save-asset-meta') { saves++; imported = JSON.parse(data); return true; }
                if (message === 'refresh-asset' && id === plist) {
                    imports++;
                    const atlas = await files.readAtlas(plist);
                    imported = { uuid: atlasId, subMetas: Object.fromEntries(atlas.sprites.map((s, index) => [
                        index, { uuid: `${atlasId}@a000${index}`, name: path.parse(s.name).name, importer: 'sprite-frame', userData: {
                            rawWidth: 8, rawHeight: 8, width: 8, height: 8, offsetX: 0, offsetY: 0,
                        } },
                    ])) };
                }
            },
        },
    };
    const convertEntry = onAssetMenu(originals[0].asset).find(item => item.label.endsWith('.convert'));
    assert.equal(convertEntry.visible, true);
    assert.equal(await convertEntry.click(), true);
    assert.deepEqual(opened, ['atlas-workbench.create']);
    const convertRequest = methods.getCreateRequest();
    assert.deepEqual([convertRequest.uuid, convertRequest.selection, convertRequest.convert, convertRequest.defaultName],
        [ids[0], ids, true, 'assets']);
    const convert = () => methods.convertAtlas('packed', convertRequest.uuid, convertRequest.selection);
    const expectUnchanged = async () => {
        assert.ok((await fs.readFile(owners[0].file)).equals(prefab));
        assert.ok((await fs.readFile(owners[1].file)).equals(scene));
        assert.equal(await files.readOptional(plist), undefined);
        assert.equal(await files.readOptional(texture), undefined);
        for (const { asset, meta } of originals) {
            assert.ok((await fs.readFile(asset.file)).equals(png));
            assert.equal(await fs.readFile(`${asset.file}.meta`, 'utf8'), meta);
        }
    };
    assert.equal(await convert(), false);
    await expectUnchanged();
    approved = true;
    tabs = [{ uuid: owners[0].uuid, dirty: false, url: owners[0].url }];
    assert.equal(await convert(), false);
    assert.match(errors.pop(), /关闭以下/);
    tabs = [];
    const material = path.join(assets, 'raw.mtl');
    await fs.writeFile(material, JSON.stringify([{ _texture: reference(`${ids[0]}@6c48a`) }]));
    assert.equal(await convert(), false);
    assert.match(errors.pop(), /raw\.mtl/);
    await fs.unlink(material);
    const script = path.join(assets, 'loader.ts');
    await fs.writeFile(script, 'bundle.load("item0/spriteFrame", SpriteFrame);');
    assert.equal(await convert(), false);
    assert.match(errors.pop(), /loader\.ts/);
    await fs.unlink(script);
    registration = 'error';
    assert.equal(await convert(), false);
    assert.match(errors.pop(), /AssetDB unavailable/);
    assert.equal(parentQueries, 1);
    await expectUnchanged();
    registration = 'invalid';
    parentQueries = saves = imports = 0;
    assert.equal(await convert(), false);
    const timeout = errors.pop();
    assert.match(timeout, /超时.*packed\.plist/);
    for (const i of [0, 1]) assert.ok(timeout.includes(`item${i}（${atlasId}@a000${i}）`), timeout);
    assert.ok(parentQueries > 1 && parentQueries <= 11);
    assert.deepEqual([saves, imports, childQueries], [1, 1, 0]);
    await expectUnchanged();
    registration = 'ready';
    failVerification = true;
    assert.equal(await convert(), false);
    assert.match(errors.pop(), /未识别迁移/);
    await expectUnchanged();
    failVerification = false;
    simulateFailedDeletion = true;
    assert.equal(await convert(), false);
    assert.match(errors.pop(), /已删除的源资源/);
    await expectUnchanged();
    simulateFailedDeletion = false;

    registration = 'delayed';
    parentQueries = saves = imports = 0;
    assert.equal(await convert(), true, errors.at(-1));
    assert.deepEqual([parentQueries, saves, imports, childQueries], [3, 1, 1, 0]);
    assert.deepEqual(await actualDependencies(owners[0].file), [`${atlasId}@a0000`, `${atlasId}@a0001`]);
    assert.deepEqual(await actualDependencies(owners[1].file), [`${atlasId}@a0000`, `${atlasId}@a0000`]);
    assert.ok((await fs.readFile(owners[0].file, 'utf8')).endsWith('\r\n'));
    assert.deepEqual(Object.values(imported.subMetas).map(frame => frame.userData.borderLeft), [1, 2]);
    for (const file of sourcePaths) {
        assert.equal(await files.readOptional(file), undefined);
        assert.equal(await files.readOptional(`${file}.meta`), undefined);
    }
});

test('converting an atlas to PNGs migrates SpriteFrame links and rolls back when verification fails', async t => {
    const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'atlas-workbench-reverse-')));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    t.after(() => { delete global.Editor; });
    const root = path.join(dir, 'assets');
    await fs.mkdir(root);
    const atlasId = '23bc856e-e2db-4180-93ae-00de6532ed50';
    const pngId = '858f5228-04d0-406f-a6a8-1bf869d15bd6';
    const imageId = 'a26bd502-a6b2-4407-88c5-cb68ee4f9eec';
    const frameId = `${atlasId}@c09d6`;
    const imageFrame = `${imageId}@f9941`;
    const plist = path.join(root, 'packed.plist');
    const png = path.join(root, 'packed.png');
    const output = path.join(root, 'packed', 'original-name.png');
    const prefab = path.join(root, 'node.prefab');
    const scene = path.join(root, 'level.scene');
    const old = { name: 'original-name.png', pixels: { width: 4, height: 5, data: Buffer.alloc(4 * 5 * 4, 255) },
        sourceWidth: 10, sourceHeight: 12, left: 2, top: 4 };
    const geometry = { rawWidth: 10, rawHeight: 12, width: 4, height: 5, offsetX: -1, offsetY: -0.5 };
    const sheet = await codec.packSprites([old], 'packed.png');
    const serialize = value => JSON.stringify(value, null, 2) + '\n';
    const asset = (uuid, file, importer, suffix = '') =>
        ({ uuid, file, importer, url: `db://assets/${path.relative(root, file).replaceAll(path.sep, '/')}${suffix}` });
    const originals = [asset(atlasId, plist, 'sprite-atlas'), asset(pngId, png, 'image')];
    const oldMeta = { uuid: atlasId, subMetas: { frame: {
        uuid: frameId, name: 'original-name', importer: 'sprite-frame', userData: { ...geometry, borderLeft: 2 },
    } } };
    const ref = (uuid, type) => ({ __uuid__: uuid, __expectedType__: type });
    const body = serialize([{ __type__: 'cc.Sprite', _spriteFrame: ref(frameId, 'cc.SpriteFrame'), _atlas: ref(atlasId, 'cc.SpriteAtlas') }]);
    const sources = [[plist, sheet.plist], [png, sheet.png], [`${plist}.meta`, serialize(oldMeta)],
        [`${png}.meta`, serialize({ uuid: pngId, subMetas: {} })]];
    for (const [file, data] of [...sources, [prefab, body], [scene, body]]) await fs.writeFile(file, data);
    const refAssets = [asset('prefab-id', prefab, 'prefab'), asset('scene-id', scene, 'scene')];
    const image = asset(imageId, output, 'image');
    const frame = asset(imageFrame, output, 'sprite-frame', '/spriteFrame');
    const rows = [...originals, ...refAssets, image, frame];
    const dependencies = async file => [...(await fs.readFile(file, 'utf8')).matchAll(/"__uuid__": "([^"]+)"/g)].map(([, id]) => id);
    const { methods } = require('../dist/main');
    const { onAssetMenu } = require('../dist/assets-menu');
    const { name, contributions } = require('../package.json');
    const errors = [];
    const notices = [];
    let failValidation = true;
    global.Editor = {
        Project: { path: dir }, I18n: { t: key => key }, Selection: { getSelected: () => [atlasId] },
        Task: { addNotice: notice => notices.push(notice) },
        Dialog: { error: async (_, info) => errors.push(info.detail), warn: async () => ({ response: 1 }) },
        Message: {
            async request(pkg, message, ...args) {
                const [id, data] = args;
                if (pkg === name) return methods[contributions.messages[message].methods[0]](...args);
                if (pkg === 'scene') return message === 'query-dirty' ? false : [];
                if (message === 'query-asset-info') {
                    const record = rows.find(row => row.uuid === id || row.file === id);
                    return record && await files.readOptional(record.file) ? record : null;
                }
                if (message === 'query-asset-meta') {
                    const value = await files.readOptional(`${id}.meta`);
                    return value ? JSON.parse(value.toString()) : null;
                }
                if (message === 'refresh-asset' && id === output) {
                    assert.ok((await fs.readFile(output)).equals(codec.restoreSprite(old)));
                    await fs.writeFile(`${output}.meta`, serialize({
                        uuid: imageId, importer: 'image', userData: { type: 'sprite-frame' },
                        subMetas: { frame: { uuid: imageFrame, importer: 'sprite-frame',
                            userData: { ...geometry, width: 1, offsetX: -3.5, borderLeft: 0 } } },
                    }));
                }
                if (message === 'save-asset-meta') { await fs.writeFile(`${output}.meta`, data); return image; }
                if (message === 'query-asset-users') {
                    const result = [];
                    for (const row of refAssets) if ((await dependencies(row.file)).includes(id)) result.push(row.uuid);
                    return result;
                }
                if (message === 'query-asset-dependencies') return failValidation ? [] : dependencies(refAssets.find(row => row.uuid === id).file);
                if (message === 'delete-asset') {
                    const asset = rows.find(row => row.uuid === id);
                    if (id === atlasId || id === pngId) {
                        for (const row of refAssets) assert.deepEqual(await dependencies(row.file), [imageFrame]);
                    }
                    await fs.unlink(asset.file);
                    await fs.unlink(`${asset.file}.meta`);
                    return asset;
                }
            },
        },
    };
    const entry = onAssetMenu(originals[0]).find(item => item.label.endsWith('.splitConvert'));
    assert.ok(entry.visible);
    const shared = path.join(root, 'other.plist');
    await fs.writeFile(shared, sheet.plist);
    assert.equal(await entry.click(), false);
    assert.match(errors.pop(), /共享图集贴图/);
    await fs.unlink(shared);
    await fs.mkdir(path.dirname(output));
    await fs.writeFile(output, 'existing');
    assert.equal(await entry.click(), false);
    assert.match(errors.pop(), /同名 PNG/);
    assert.equal(await fs.readFile(output, 'utf8'), 'existing');
    await fs.unlink(output);
    assert.equal(await entry.click(), false);
    assert.match(errors.pop(), /未识别迁移/);
    for (const [file, data] of [...sources, [prefab, body], [scene, body]]) assert.ok((await fs.readFile(file)).equals(Buffer.from(data)));
    assert.deepEqual(await fs.readdir(path.dirname(output)), []);
    failValidation = false;
    assert.equal(await entry.click(), true, errors.at(-1));
    for (const [file] of sources) assert.equal(await files.readOptional(file), undefined);
    assert.ok((await fs.readFile(output)).equals(codec.restoreSprite(old)));
    for (const file of [prefab, scene]) {
        const [node] = JSON.parse(await fs.readFile(file, 'utf8'));
        assert.equal(node._atlas, null);
        assert.equal(node._spriteFrame.__uuid__, imageFrame);
    }
    const settings = JSON.parse(await fs.readFile(`${output}.meta`, 'utf8')).subMetas.frame.userData;
    assert.equal(settings.borderLeft, 2);
    assert.equal(settings.width, 4);
    assert.equal(settings.offsetX, -1);
    assert.equal(settings.trimType, 'custom');
    assert.equal(notices.length, 1);
});

test('renaming migrates sprite references, retains PNG and other frames, and rolls back failed imports', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'atlas-workbench-rename-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    t.after(() => { delete global.Editor; });
    const assets = path.join(root, 'assets');
    await fs.mkdir(assets);
    const plistPath = path.join(assets, 'sheet.plist');
    const pngPath = path.join(assets, 'sheet.png');
    const bitmap = new PNG({ width: 3, height: 4 });
    bitmap.data.fill(255);
    const sprites = ['original', 'other.png'].map(name => codec.prepareSprite(name, PNG.sync.write(bitmap)));
    await files.writeAtlas(plistPath, sprites, root);
    const atlasUuid = 'f2a9a3a3-d62a-429c-83df-8ff424bc75df';
    const frameUuid = `${atlasUuid}@keep`;
    // Not reported by AssetDB: must not enumerate/read unrelated project files.
    const unrelated = path.join(assets, 'unindexed.prefab');
    const unrelatedBytes = Buffer.from(`invalid JSON "${frameUuid}"`);
    await fs.writeFile(unrelated, unrelatedBytes);
    const metaPath = `${plistPath}.meta`;
    const meta = { uuid: atlasUuid, subMetas: {
        keep: { uuid: frameUuid, importer: 'sprite-frame', name: 'original', userData: { borderLeft: 1 } },
        second: { uuid: `${atlasUuid}@other`, importer: 'sprite-frame', name: 'other', userData: {} },
    } };
    await fs.writeFile(metaPath, JSON.stringify(meta, null, 2));
    let regenerate = false;
    let failDependencies = false;
    let indexedAnimation = false;
    let lateUserReported = false;
    const prefabPath = path.join(assets, 'level.prefab');
    await fs.writeFile(prefabPath, JSON.stringify([{ __type__: 'cc.Sprite', _spriteFrame: { __uuid__: frameUuid }, _atlas: { __uuid__: atlasUuid } }]));
    const atlas = { uuid: atlasUuid, file: plistPath, url: 'db://assets/sheet.plist', importer: 'sprite-atlas' };
    global.Editor = {
        Project: { path: root },
        Utils: { UUID: { nameToSubId: name => name } },
        I18n: { t: key => key },
        Message: { async request(_pkg, message, id) {
            if (message === 'query-asset-info') {
                if (id === atlasUuid) return atlas;
                if (id === prefabPath || id === 'prefab') return { uuid: 'prefab', file: prefabPath, url: 'db://assets/level.prefab' };
                if (id === 'animation') return { uuid: id, file: path.join(assets, 'unsupported.anim'), url: 'db://assets/unsupported.anim' };
                if (id === 'late-user') return { uuid: id, file: path.join(assets, 'late.prefab'), url: 'db://assets/late.prefab' };
                const latest = JSON.parse(await fs.readFile(metaPath, 'utf8'));
                const frame = Object.values(latest.subMetas).find(frame => frame.uuid === id);
                return frame ? { uuid: id, url: `db://assets/sheet.plist/${frame.name}`, importer: 'sprite-frame' } : null;
            }
            if (message === 'query-dirty') return false;
            if (message === 'multi-scene-query') return [];
            if (message === 'query-asset-users') return (await fs.readFile(prefabPath, 'utf8')).includes(id)
                ? ['prefab', ...(indexedAnimation ? ['animation'] : []), ...(lateUserReported ? ['late-user'] : [])] : [];
            if (message === 'query-asset-dependencies') return failDependencies ? [] : [JSON.parse(await fs.readFile(prefabPath, 'utf8'))[0]._spriteFrame.__uuid__];
            if (message === 'query-asset-meta') return { displayName: '', id: '', name: '', ...JSON.parse(await fs.readFile(metaPath, 'utf8')) };
            if (message === 'refresh-asset' && id === plistPath) {
                const next = JSON.parse(await fs.readFile(metaPath, 'utf8'));
                for (const frame of Object.values(next.subMetas)) {
                    if (frame.name === 'other') continue;
                    frame.uuid = `${atlasUuid}@${frame.name === 'original' ? 'keep' : frame.name}`;
                    if (regenerate && frame.name === 'bad') frame.userData.borderLeft = 99;
                    if (frame.name === 'late') lateUserReported = true;
                }
                await fs.writeFile(metaPath, JSON.stringify(next, null, 2));
            }
        } },
    };
    const { renameFrame } = require('../dist/editor/rename-frame');
    const png = await fs.readFile(pngPath);
    await assert.rejects(renameFrame(frameUuid, 'other.png', 'original'), /同名/);
    await assert.rejects(renameFrame(frameUuid, '../invalid', 'original'), /文件名/);
    assert.equal(await renameFrame(frameUuid, 'renamed.png', 'original'), true);
    assert.ok((await fs.readFile(pngPath)).equals(png));
    assert.ok((await fs.readFile(unrelated)).equals(unrelatedBytes));
    const renamedUuid = `${atlasUuid}@renamed`;
    assert.equal(JSON.parse(await fs.readFile(metaPath, 'utf8')).subMetas.renamed.uuid, renamedUuid);
    const prefab = JSON.parse(await fs.readFile(prefabPath, 'utf8'))[0];
    assert.equal(prefab._spriteFrame.__uuid__, renamedUuid);
    assert.equal(prefab._atlas.__uuid__, atlasUuid);
    const updated = await files.readAtlas(plistPath);
    assert.deepEqual(updated.sprites.map(sprite => sprite.name), ['renamed', 'other.png']);
    await assert.rejects(renameFrame(renamedUuid, 'another', 'original'), /编辑期间/);
    const before = await fs.readFile(plistPath);
    const metaBefore = await fs.readFile(metaPath);
    regenerate = true;
    await assert.rejects(renameFrame(renamedUuid, 'bad', 'renamed'), /UUID 或设置变化/);
    assert.ok((await fs.readFile(plistPath)).equals(before));
    assert.ok((await fs.readFile(metaPath)).equals(metaBefore));
    const prefabBefore = await fs.readFile(prefabPath);
    failDependencies = true;
    await assert.rejects(renameFrame(renamedUuid, 'broken', 'renamed'), /未识别/);
    assert.ok((await fs.readFile(plistPath)).equals(before));
    assert.ok((await fs.readFile(prefabPath)).equals(prefabBefore));
    assert.ok((await fs.readFile(metaPath)).equals(metaBefore));
    failDependencies = false;
    await fs.writeFile(path.join(assets, 'unsupported.anim'), JSON.stringify({ frame: renamedUuid }));
    indexedAnimation = true;
    await assert.rejects(renameFrame(renamedUuid, 'blocked', 'renamed'), /仅支持 Prefab \/ Scene/);
    assert.ok((await fs.readFile(plistPath)).equals(before));
    indexedAnimation = false;
    // A newly reported user during atlas import must abort before any reference write.
    await assert.rejects(renameFrame(renamedUuid, 'late', 'renamed'), /无法迁移/);
    assert.ok((await fs.readFile(plistPath)).equals(before));
    assert.ok((await fs.readFile(prefabPath)).equals(prefabBefore));
    assert.ok((await fs.readFile(metaPath)).equals(metaBefore));
});

test('repeated additions share a request while distinct additions queue and panels can open during imports', async () => {
    const { runInNewContext } = require('node:vm');
    const source = await fs.readFile(path.join(__dirname, '../dist/main.js'), 'utf8');
    const calls = [];
    const errors = [];
    const started = [];
    let resolveFirst;
    let resolveSlow;
    let closeError;
    const firstImport = new Promise(resolve => { resolveFirst = resolve; });
    const slowImport = new Promise(resolve => { resolveSlow = resolve; });
    const errorClosed = new Promise(resolve => { closeError = resolve; });
    const operations = {
        defaultAtlasName: async () => 'images',
        addDropped: async (_uuid, paths) => {
            calls.push(paths[0]);
            if (paths[0] === 'first.png') return firstImport;
            if (paths[0] === 'slow.png') return slowImport;
            if (paths[0] === 'failed.png') throw new Error('failed import');
            return true;
        },
    };
    const module = { exports: {} };
    const messages = { t: key => key, CREATE_PANEL: 'atlas-workbench.create' };
    const Editor = {
        Panel: { open: async () => true },
        Message: { broadcast() {} },
        Dialog: {
            info: async () => assert.fail('Additions and panel opening must not display busy'),
            error: async (_title, options) => { errors.push(options.detail); return errorClosed; },
        },
    };
    runInNewContext(source, {
        exports: module.exports, module, Editor, Error,
        console: { info: (_prefix, data) => started.push(data), error() {} },
        require: name => name === './editor/operations' ? operations : name === './editor/messages' ? messages : {},
    });
    const { methods } = module.exports;
    const first = methods.addDropped('atlas', ['first.png']);
    assert.equal(methods.addDropped('atlas', ['first.png']), first);
    const second = methods.addDropped('atlas', ['second.png']);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls, ['first.png']);
    assert.equal(await methods.openCreate('source', ['source']), true);
    resolveFirst(true);
    assert.deepEqual(await Promise.all([first, second]), [true, true]);
    assert.deepEqual(calls, ['first.png', 'second.png']);

    const failed = methods.addDropped('atlas', ['failed.png']);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(errors, ['failed import']);
    // The previous error dialog is still open, but resource work has already ended.
    assert.equal(await methods.addDropped('atlas', ['after-error.png']), true);
    closeError();
    assert.equal(await failed, false);
    assert.equal(calls.at(-1), 'after-error.png');
    const slow = methods.addDropped('atlas', ['slow.png']);
    const cancelled = methods.addDropped('atlas', ['cancelled.png']);
    await new Promise(resolve => setImmediate(resolve));
    module.exports.unload();
    resolveSlow(true);
    assert.equal(await slow, true);
    assert.equal(await cancelled, false);
    assert.equal(calls.includes('cancelled.png'), false);
});

test('create panel fetches the pending selection on ready and submits the name the user entered', async t => {
    const entry = require.resolve('../dist/panel/create');
    t.after(() => { delete require.cache[entry]; delete global.Editor; });
    const request = { revision: 1, uuid: 'one', selection: ['one', 'two'], convert: false, defaultName: 'board-images' };
    const calls = [];
    const listeners = new Map();
    const disabled = new Set(['disabled']);
    const elements = { name: { value: '' }, progress: { textContent: '' }, submit: {
        isConnected: true,
        toggleAttribute: (key, value) => value ? disabled.add(key) : disabled.delete(key),
        setAttribute: key => disabled.add(key),
        addEventListener: (event, listener) => listeners.set(event, listener),
    } };
    global.Editor = {
        I18n: { t: key => key },
        Panel: { define: options => options, close: async id => calls.push(['close', id]) },
        Message: { request: async (_pkg, method, ...args) => {
            calls.push([method, ...args]);
            return method === 'get-create-request' ? request : true;
        } },
    };
    const panel = require(entry);
    panel.ready.call({ $: elements });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(elements.name.value, 'board-images');
    assert.equal(disabled.has('disabled'), false);
    elements.name.value = 'custom';
    panel.methods.onCreateRequest({ ...request });
    assert.equal(elements.name.value, 'custom');
    await listeners.get('confirm')();
    assert.deepEqual(calls, [
        ['get-create-request'],
        ['create-atlas', 'custom', 'one', ['one', 'two']],
        ['close', 'atlas-workbench.create'],
    ]);
    panel.close();
});

test('rename panel restores its target, keeps typed text on duplicate broadcasts and submits the original identity', async t => {
    const entry = require.resolve('../dist/panel/rename');
    t.after(() => { delete require.cache[entry]; delete global.Editor; });
    const request = { uuid: 'atlas@frame', name: 'original', atlas: '/assets/sheet.plist' };
    const calls = [];
    const listeners = new Map();
    const elements = { name: { value: '' }, target: { textContent: '' }, submit: {
        toggleAttribute() {}, setAttribute() {},
        addEventListener: (event, listener) => listeners.set(event, listener),
    } };
    global.Editor = {
        I18n: { t: key => key },
        Panel: { define: options => options, close: async id => calls.push(['close', id]) },
        Message: { request: async (_pkg, method, ...args) => {
            calls.push([method, ...args]);
            return method === 'get-rename-request' ? request : true;
        } },
    };
    const panel = require(entry);
    panel.ready.call({ $: elements });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(elements.name.value, 'original');
    assert.match(elements.target.textContent, /sheet.plist/);
    elements.name.value = 'custom';
    panel.methods.onRenameRequest({ ...request });
    assert.equal(elements.name.value, 'custom');
    await listeners.get('confirm')();
    assert.deepEqual(calls, [
        ['get-rename-request'],
        ['rename-frame', 'atlas@frame', 'custom', 'original'],
        ['close', 'atlas-workbench.rename'],
    ]);
    panel.close();
});

test('background reference recheck skips unchanged files and detects changed or new references', async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'atlas-workbench-rescan-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const { findReferences } = require('../dist/editor/reference-migration');
    const uuid = 'fc991dd7-0033-4b80-9d41-c8a86a702e59@f9941';
    const scope = { root: dir, sources: new Map([[uuid, uuid]]), frames: new Set([uuid]),
        ownMetas: new Set(), pathLiterals: new Set() };
    const quiet = () => {};
    const unchanged = path.join(dir, 'unrelated.prefab');
    const edited = path.join(dir, 'level.scene');
    const added = path.join(dir, 'added.prefab');
    for (const file of [unchanged, edited]) await fs.writeFile(file, '[]');
    const initial = await findReferences(scope, quiet);
    assert.equal(initial.read, 2);
    assert.equal(initial.files.length, 0);
    const reference = JSON.stringify([{ _spriteFrame: { __uuid__: uuid, __expectedType__: 'cc.SpriteFrame' } }]);
    await fs.writeFile(edited, reference);
    await fs.writeFile(added, reference);
    const recheck = await findReferences({ ...scope, previous: initial.snapshot }, quiet);
    assert.equal(recheck.visited, 3);
    assert.equal(recheck.read, 2);
    assert.deepEqual(new Set(recheck.files.map(file => file.path)), new Set([edited, added]));
    assert.ok(recheck.files.every(file => file.before.equals(Buffer.from(reference))));
});

test('native drops route expanded child rows to their atlas and track the source of each export', () => {
    const { runInNewContext } = require('node:vm');
    const { installDropListeners } = require('../dist/editor/native-drop');
    const requests = [];
    const fileDrags = [];
    const listeners = new Map();
    const window = { addEventListener: (event, handler) => listeners.set(event, handler), setTimeout() {} };
    const document = { querySelectorAll: () => [] };
    class Element {
        constructor(selector, asset, value) {
            this.selector = selector;
            this.__vue__ = { $props: { asset } };
            this.value = value;
        }
        matches(selector) { return selector === this.selector; }
        querySelector() { return undefined; }
        getAttribute(key) { return key === 'value' ? this.value : null; }
    }
    let selected = [];
    const Editor = {
        App: { version: '3.8.8' },
        Selection: { getSelected: () => selected },
        Message: { request: (...args) => { requests.push(args); return Promise.resolve(true); } },
    };
    const useModule = name => name === 'electron' ? { ipcRenderer: { send: (...args) => fileDrags.push(args) } }
        : { lstatSync: () => ({ isFile: () => true, isDirectory: () => false }) };
    runInNewContext(`(${installDropListeners.toString()})(true, 'file-drag')`, {
        window, document, Element, Editor, AbortController, require: useModule,
    });
    const child = { uuid: 'atlas@child', importer: 'sprite-frame', url: 'db://assets/atlas.plist/child' };
    const next = { ...child, uuid: 'atlas@next', url: 'db://assets/atlas.plist/next' };
    const folder = { uuid: 'folder', isDirectory: true, url: 'db://assets/folder' };
    function transfer(files = []) {
        const values = new Map();
        return { files, types: files.length ? ['Files'] : [], setData: (key, value) => values.set(key, value),
            getData: key => values.get(key) ?? '' };
    }
    function dispatch(type, asset, dataTransfer, modifiers = {}, elements) {
        let prevented = false;
        listeners.get(type)({
            composedPath: () => elements ?? [new Element('div.tree-node', asset), new Element('ui-drag-area.tree'), new Element('div.assets')],
            dataTransfer,
            ...modifiers,
            preventDefault: () => { prevented = true; },
            stopImmediatePropagation() {},
        });
        return prevented;
    }
    const png = transfer([{ path: path.resolve('child-test.png') }]);
    assert.equal(dispatch('dragover', child, png), true);
    assert.equal(dispatch('drop', child, png), true);
    assert.equal(dispatch('drop', folder, png), false);
    assert.equal(requests[0][1], 'add-dropped');
    assert.equal(requests[0][2], 'atlas');
    for (const source of [child, next]) {
        const data = transfer();
        selected = [source.uuid];
        dispatch('dragstart', source, data);
        selected = [source.uuid, 'some-other-asset'];
        assert.equal(dispatch('dragover', folder, data), true);
        assert.equal(dispatch('drop', folder, data), true);
        dispatch('dragend', source, data);
    }
    assert.deepEqual(requests.slice(1), [
        ['atlas-workbench', 'split-frame', child.uuid, folder.uuid],
        ['atlas-workbench', 'split-frame', next.uuid, folder.uuid],
    ]);
    assert.equal(dispatch('dragstart', child, transfer(), { ctrlKey: true }), false);
    const preview = [new Element('ui-drag-item.item[type="cc.SpriteFrame"]', undefined, next.uuid), new Element('section.preview')];
    assert.equal(dispatch('dragstart', null, transfer(), { ctrlKey: true }, preview), false);
    assert.equal(dispatch('dragstart', null, transfer(), { altKey: true }, preview), false);
    assert.equal(dispatch('dragstart', null, transfer(), { ctrlKey: true, shiftKey: true }, preview), false);
    assert.equal(dispatch('dragstart', null, transfer(), {}, preview), false);
    const handle = [new Element('[data-atlas-workbench-drag-file]'), new Element('div.tree-node', child),
        new Element('ui-drag-area.tree'), new Element('div.assets')];
    assert.equal(dispatch('dragstart', child, transfer(), {}, handle), true);
    assert.deepEqual(fileDrags, [['file-drag', child.uuid]]);
    selected = [child.uuid, next.uuid];
    dispatch('pointerdown', child, null, { button: 0 }, handle);
    selected = [child.uuid]; // The row's own press handler collapsed the live selection.
    dispatch('dragstart', child, transfer(), {}, handle);
    assert.deepEqual(Array.from(fileDrags[1][1]), [child.uuid, next.uuid]);
    selected = [child.uuid, next.uuid];
    const multi = transfer();
    dispatch('dragstart', child, multi);
    selected = [];
    dispatch('drop', folder, multi);
    assert.deepEqual(Array.from(requests.at(-1)[2]), [child.uuid, next.uuid]);
});

test('native drop registers and cleans up on both supported Creator versions', async () => {
    const { runInNewContext } = require('node:vm');
    const { EventEmitter } = require('node:events');
    const { enableNativeDrop, installDropListeners } = require('../dist/editor/native-drop');
    for (const version of ['3.8.7', '3.8.8', '3.8.9']) {
        const scripts = [];
        const contents = Object.assign(new EventEmitter(), {
            getURL: () => 'file:///Applications/CocosCreator.app/Contents/Resources/app.asar/editor.html',
            isDestroyed: () => false,
            executeJavaScript: async script => { scripts.push(script); },
        });
        let drag;
        contents.mainFrame = {};
        contents.startDrag = item => { drag = item; };
        const files = ['/tmp/a.png', '/tmp/b.png'];
        const nativeImage = { createFromPath: () => ({ isEmpty: () => false, getSize: () => ({ width: 8, height: 8 }), resize: () => ({}) }) };
        const electron = { nativeImage, app: new EventEmitter(), ipcMain: new EventEmitter(),
            BrowserWindow: { getAllWindows: () => [{ webContents: contents }] } };
        const stop = runInNewContext(`(${enableNativeDrop.toString()})()`, {
            Editor: { App: { version } }, require: () => electron, process: { platform: 'darwin' },
            installDropListeners, messages_1: { t: key => key }, drag_file_1: { stageSpriteDragFiles: async () => files },
        });
        const supported = version !== '3.8.9';
        assert.equal(scripts.length, Number(supported));
        assert.equal(electron.ipcMain.listenerCount('atlas-workbench:start-file-drag'), Number(supported));
        if (supported) {
            const [start] = electron.ipcMain.listeners('atlas-workbench:start-file-drag');
            await start({ sender: contents, senderFrame: contents.mainFrame }, ['atlas@a', 'atlas@b']);
            assert.deepEqual(drag.files, files);
        }
        stop();
        assert.equal(electron.ipcMain.listenerCount('atlas-workbench:start-file-drag'), 0);
        assert.equal(contents.listenerCount('did-finish-load'), 0);
    }
});

test('image jobs pack and split without changing RGBA bytes or original canvas', async t => {
    const { runImageJob } = require('../dist/atlas/packing');
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'atlas-workbench-image-job-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const input = path.join(dir, 'sample.png');
    const image = new PNG({ width: 9, height: 7 });
    image.data.set([2, 45, 200, 1, 42, 99, 7, 0, 11, 99, 42, 128], (9 * 3 + 2) * 4);
    await fs.writeFile(input, PNG.sync.write(image));
    const { frames, packed } = await runImageJob({ kind: 'create', paths: [input], textureName: 'atlas.png' });
    assert.deepEqual(frames[0].pixels, { width: 3, height: 1 });
    const plist = path.join(dir, 'atlas.plist');
    await fs.writeFile(plist, packed.plist);
    await fs.writeFile(path.join(dir, 'atlas.png'), packed.png);
    const [out] = await runImageJob({ kind: 'split', path: plist });
    const decoded = codec.decodePng(out.data);
    assert.equal(out.name, 'sample.png');
    assert.deepEqual([decoded.width, decoded.height], [9, 7]);
    assert.deepEqual(decoded.data, image.data);
});

test('CLI returns JSON, resolves paths from cwd, and preserves conflicting outputs', async t => {
    const { spawnSync } = require('node:child_process');
    const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'atlas-cli-'));
    t.after(() => fs.rm(cwd, { recursive: true, force: true }));
    function call(args, status = 0) {
        const result = spawnSync(process.execPath, [require.resolve('../dist/cli'), ...args], { cwd, encoding: 'utf8' });
        assert.equal(result.status, status, result.stderr);
        const reply = JSON.parse(status ? result.stderr.trim().split('\n').at(-1) : result.stdout);
        assert.equal(reply.ok, status === 0);
        return reply;
    }
    const image = new PNG({ width: 2, height: 2 });
    image.data.fill(127);
    await fs.writeFile(path.join(cwd, 'test 图.png'), PNG.sync.write(image));
    assert.ok(call(['--help']).commands.split);
    assert.equal(call(['pack', 'out/demo.plist', 'test 图.png']).frameCount, 1);
    call(['pack', 'out/demo.plist', 'test 图.png'], 1);
    assert.equal(call(['inspect', 'out/demo.plist']).frames[0].name, 'test 图.png');
    const args = ['split', 'out/demo.plist', 'frames'];
    const [file] = call(args).files;
    assert.deepEqual(codec.decodePng(await fs.readFile(file)).data, image.data);
    assert.deepEqual(call(args).files, [file]);
    await fs.writeFile(file, 'keep');
    call(args, 1);
    assert.equal(await fs.readFile(file, 'utf8'), 'keep');
});
