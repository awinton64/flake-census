import { mkdir, open, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';

import { generateReport, runBatch } from './census.mjs';
import { runOmegaAgents } from './omega-agents.mjs';
import { readJsonIfPresent, writeJsonAtomically } from './shift-checkpoint.mjs';

const { positionals: [directory], values } = parseArgs({
  allowPositionals: true,
  options: { smoke: { type: 'boolean' }, 'live-agents': { type: 'boolean' }, resume: { type: 'boolean' } },
});
if (!directory) throw new Error('Usage: node src/shift.mjs <run-directory> [--smoke] [--live-agents]');
const live = !values.smoke || values['live-agents'];
const batchCount = values.smoke ? 3 : 14;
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
function log(event, data = {}) {
  console.log(JSON.stringify({ at: new Date().toISOString(), event, ...data }));
}

try {
  const checkpointPath = join(directory, 'shift-plan.json');
  const parameters = { batchCount, interval, live, smoke: Boolean(values.smoke) };
  const plan = values.resume
    ? await readJsonIfPresent(checkpointPath)
    : { parameters, startedAt: Date.now() };
  if (!plan || JSON.stringify(plan.parameters) !== JSON.stringify(parameters) || !Number.isSafeInteger(plan.startedAt)) {
    throw new Error('Run settings must match the original shift plan');
  }
  if (!values.resume) await writeJsonAtomically(checkpointPath, plan);
  const completedBatches = values.resume ? generateReport(directory).batches : 0;
  log(values.resume ? 'shift_resumed' : 'shift_started', { ...parameters, completedBatches });
  const reportAfter = [1, Math.ceil(batchCount / 2), batchCount];
  let agentFailures = 0;

  async function makeReport(totals) {
    if (!live || !reportAfter.includes(totals.batches)) return;
    const destination = join(directory, 'report-' + totals.batches + '.json');
    const prior = await readJsonIfPresent(destination);
    if (prior?.status === 'completed') return;
    if (prior) {
      agentFailures++;
      log('omega_incomplete_checkpoint', { atBatch: totals.batches, status: prior.status });
      return;
    }
    await writeJsonAtomically(destination, { status: 'started', totals });
    let result;
    try {
      result = await runOmegaAgents(totals, { apiKey });
    } catch (error) {
      agentFailures++;
      await writeJsonAtomically(destination, { status: 'failed', totals, errorType: error.name });
      log('omega_failed', { atBatch: totals.batches, errorType: error.name });
      return;
    }
    await writeJsonAtomically(destination, { status: 'completed', totals, ...result });
    log('omega_complete', { atBatch: totals.batches, ...result });
  }

  if (values.resume && live) {
    for (const index of reportAfter.filter(index => index < completedBatches)) {
      const prior = await readJsonIfPresent(join(directory, 'report-' + index + '.json'));
      if (prior?.status !== 'completed') agentFailures++;
    }
    if (completedBatches) await makeReport(generateReport(directory));
  }
  for (let batchIndex = completedBatches; batchIndex < batchCount; batchIndex++) {
    await sleep(Math.max(0, plan.startedAt + batchIndex * interval - Date.now()));
    const batch = runBatch(settings);
    const totals = generateReport(directory);
    log('batch_committed', { index: batch.startBatch, totals });
    await makeReport(totals);
  }
  log('shift_finished', { elapsedMs: Date.now() - plan.startedAt, agentFailures });
  if (agentFailures) process.exitCode = 1;
} finally {
  await unlink(lockPath);
}
