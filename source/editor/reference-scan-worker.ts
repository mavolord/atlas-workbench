import { parentPort, workerData } from 'node:worker_threads';
import { scanReferenceFiles } from './reference-migration';
import type { ScanInput } from './reference-migration';

if (!parentPort) throw new Error('引用扫描需要在后台线程执行。');
const port = parentPort;
void scanReferenceFiles(workerData as ScanInput, count => port.postMessage({ count })).then(
    result => port.postMessage({ result }),
    error => port.postMessage({ error: error instanceof Error ? error.message : String(error) }),
);
