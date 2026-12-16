import { mkdir, open, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';

import { generateReport, runBatch } from './census.mjs';
import { runOmegaAgents } from './omega-agents.mjs';

const { positionals: [directory], values } = parseArgs({
  allowPositionals: true,
  options: { smoke: { type: 'boolean' }, 'live-agents': { type: 'boolean' }, resume: { type: 'boolean' } },
});
if (!directory) throw new Error('Usage: node src/shift.mjs <run-directory> [--smoke] [--live-agents]');
const live = !values.smoke || values['live-agents'];
const batchCount = values.smoke ? 3 : 13;
const interval = values.smoke ? 0 : 30 * 60 * 1000;
const apiKey = process.env.OPENROUTER_API_KEY;

if (live && !apiKey) throw new Error('OPENROUTER_API_KEY is required for live Omega agents');
if (!values.resume) await mkdir(directory);
const lockPath = join(directory, 'worker.lock');
const lock = await open(lockPath, 'wx');
await lock.writeFile(String(process.pid) + '\n');
await lock.close();

const settings = {
  directory,
  batchCount,
  samplesPerBatch: 16,
  batchesToRun: 1,
  cases: [
    { id: 'ordered-control', probe: 'receipt-count', failEvery: 0 },
    { id: 'lost-tail-on-restore', probe: 'restore', failEvery: 23 },
    { id: 'duplicate-on-retry', probe: 'retry', failEvery: 7 },
  ],
};
const startedAt = performance.now();
function log(event, data = {}) {
  console.log(JSON.stringify({ at: new Date().toISOString(), event, ...data }));
}

try {
  const completedBatches = values.resume ? generateReport(directory).batches : 0;
  log(values.resume ? 'shift_resumed' : 'shift_started', { batchCount, intervalMs: interval, live, smoke: Boolean(values.smoke), completedBatches });
  let agentFailures = 0;
  for (let batchIndex = completedBatches; batchIndex < batchCount; batchIndex++) {
    await sleep(Math.max(0, startedAt + (batchIndex - completedBatches) * interval - performance.now()));
    const batch = runBatch(settings);
    if (!batch.batchesRun) break;
    const totals = generateReport(directory);
    log('batch_committed', { index: batch.startBatch, totals });

    if (live && [1, Math.ceil(batchCount / 2), batchCount].includes(totals.batches)) {
      try {
        const result = await runOmegaAgents(totals, { apiKey });
        log('omega_complete', { atBatch: totals.batches, ...result });
      } catch (error) {
        agentFailures++;
        log('omega_failed', { atBatch: totals.batches, errorType: error.name });
      }
    }
  }
  log('shift_finished', { elapsedMs: Math.round(performance.now() - startedAt), agentFailures });
  if (agentFailures) process.exitCode = 1;
} finally {
  await unlink(lockPath);
}
