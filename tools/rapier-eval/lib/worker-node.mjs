import { parentPort, workerData } from 'node:worker_threads';
import { loadAs, loadRapier } from './common.mjs';
import { asSim, rapierSim, serve } from './worker-sim.mjs';

const sim = workerData.kind === 'rapier' ? rapierSim(await loadRapier()) : asSim(await loadAs());
parentPort.postMessage('ready');
serve(sim, workerData.shared);
