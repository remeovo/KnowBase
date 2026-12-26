const { parentPort, workerData } = require('node:worker_threads');
const { runDependency } = require('./dependencies.cjs');

runDependency(workerData).then((result) => parentPort.postMessage(result));
