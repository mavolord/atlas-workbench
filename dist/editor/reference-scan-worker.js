"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const node_worker_threads_1 = require("node:worker_threads");
const reference_migration_1 = require("./reference-migration");
if (!node_worker_threads_1.parentPort)
    throw new Error('引用扫描需要在后台线程执行。');
const port = node_worker_threads_1.parentPort;
void (0, reference_migration_1.scanReferenceFiles)(node_worker_threads_1.workerData, count => port.postMessage({ count })).then(result => port.postMessage({ result }), error => port.postMessage({ error: error instanceof Error ? error.message : String(error) }));
