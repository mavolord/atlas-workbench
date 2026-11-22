import { fork, type ForkOptions } from 'node:child_process';
import type { packSprites, prepareSprite, restoreSprite } from './codec';
import type { loadPngInputs, packAddition, packPngFiles, readAtlas, splitAtlasImages } from './files';

type Job =
    | { kind: 'create'; paths: readonly string[]; textureName: string }
    | { kind: 'split'; path: string }
    | { kind: 'load'; paths: Parameters<typeof loadPngInputs>[0] }
    | { kind: 'add'; plistPath: string; plist: Buffer; paths: readonly string[] }
    | { kind: 'read'; path: string; frameName?: string | readonly string[] }
    | { kind: 'prepare'; inputs: Parameters<typeof prepareSprite>[] }
    | { kind: 'restore'; sprites: readonly Parameters<typeof restoreSprite>[0][] }
    | { kind: 'pack'; args: Parameters<typeof packSprites> };
type Results = {
    create: Awaited<ReturnType<typeof packPngFiles>>;
    split: Awaited<ReturnType<typeof splitAtlasImages>>;
    load: Awaited<ReturnType<typeof loadPngInputs>>;
    add: Awaited<ReturnType<typeof packAddition>>;
    read: Awaited<ReturnType<typeof readAtlas>>;
    prepare: ReturnType<typeof prepareSprite>[];
    restore: ReturnType<typeof restoreSprite>[];
    pack: Awaited<ReturnType<typeof packSprites>>;
};

export const inCreator = (process as NodeJS.Process & { type?: string }).type === 'browser';

export function runImageJob<K extends Job['kind']>(job: Extract<Job, { kind: K }> & { kind: K }): Promise<Results[K]> {
    // Plain Node mode also lets sharp load its own binaries, outside Creator's loader.
    return new Promise((resolve, reject) => {
        const options: ForkOptions & { windowsHide: boolean } = {
            execArgv: [],
            env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
            stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
            serialization: 'advanced',
            windowsHide: true,
        };
        const child = fork(__filename, [], options);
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
        child.once('message', (reply: { result: Results[K] } | { error: string }) => {
            clearTimeout(timer);
            if ('error' in reply) reject(new Error(reply.error));
            else resolve(reply.result);
        });
        child.send(job, error => {
            if (!error) return;
            clearTimeout(timer);
            child.kill();
            reject(error);
        });
    });
}

async function execute(job: Job): Promise<Results[Job['kind']]> {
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
    if (job.kind === 'restore') return job.sprites.map(codec.restoreSprite);
    return job.kind === 'prepare' ? job.inputs.map(args => codec.prepareSprite(...args)) : codec.packSprites(...job.args);
}

if (require.main === module && process.send) {
    process.once('message', (job: Job) => {
        const finish = (reply: object) => process.send?.(reply, () => process.disconnect?.());
        void execute(job).then(
            result => finish({ result }),
            error => finish({ error: error instanceof Error ? error.message : String(error) }),
        );
    });
}
