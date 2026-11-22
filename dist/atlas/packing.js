"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.inCreator = void 0;
exports.runImageJob = runImageJob;
const node_child_process_1 = require("node:child_process");
exports.inCreator = process.type === 'browser';
function runImageJob(job) {
    // Plain Node mode also lets sharp load its own binaries, outside Creator's loader.
    return new Promise((resolve, reject) => {
        const options = {
            execArgv: [],
            env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
            stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
            serialization: 'advanced',
            windowsHide: true,
        };
        const child = (0, node_child_process_1.fork)(__filename, [], options);
        const timer = setTimeout(() => {
            child.kill();
            reject(new Error('后台图像处理超时（120 秒）。'));
        }, 120_000);
        child.once('error', error => {
            clearTimeout(timer);
            reject(error);
        });
        child.once('exit', (code, signal) => {
            clearTimeout(timer);
            reject(new Error(`后台图像处理进程退出：${signal ?? code}`));
        });
        child.once('message', (reply) => {
            clearTimeout(timer);
            if ('error' in reply)
                reject(new Error(reply.error));
            else
                resolve(reply.result);
        });
        child.send(job, error => {
            if (!error)
                return;
            clearTimeout(timer);
            child.kill();
            reject(error);
        });
    });
}
async function execute(job) {
    if (job.kind === 'split' || job.kind === 'create') {
        const files = await import('./files.js');
        return job.kind === 'split' ? files.splitAtlasImages(job.path) : files.packPngFiles(job.paths, job.textureName);
    }
    if (job.kind === 'add') {
        const { packAddition } = await import('./files.js');
        return packAddition(job.plistPath, job.plist, job.paths);
    }
    if (job.kind === 'load' || job.kind === 'read') {
        const files = await import('./files.js');
        return job.kind === 'load' ? files.loadPngInputs(job.paths) : files.readAtlas(job.path, job.frameName);
    }
    const codec = await import('./codec.js');
    if (job.kind === 'restore')
        return job.sprites.map(codec.restoreSprite);
    return job.kind === 'prepare' ? job.inputs.map(args => codec.prepareSprite(...args)) : codec.packSprites(...job.args);
}
if (require.main === module && process.send) {
    process.once('message', (job) => {
        const finish = (reply) => process.send?.(reply, () => process.disconnect?.());
        void execute(job).then(result => finish({ result }), error => finish({ error: error instanceof Error ? error.message : String(error) }));
    });
}
