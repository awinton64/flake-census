import { appendFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';

import { generateReport, runBatch } from './census.mjs';
import { createRunDirectory } from './run-directory.mjs';
import { runOmegaAgents } from './omega-agents.mjs';
import { readJsonIfPresent, writeJsonAtomically } from './shift-checkpoint.mjs';

const { positionals: [runId, ...extraPositionals], values } = parseArgs({
  allowPositionals: true,
  options: { smoke: { type: 'boolean' }, 'live-agents': { type: 'boolean' }, resume: { type: 'boolean' } },
});
if (!runId || extraPositionals.length) throw new Error('Usage: node src/shift.mjs <run-id> [--smoke] [--live-agents]');
const live = !values.smoke || Boolean(values['live-agents']);
const batchCount = values.smoke ? 3 : 14;
const interval = values.smoke ? 0 : 30 * 60 * 1000;
const apiKey = process.env.OPENROUTER_API_KEY;

if (live && !apiKey) throw new Error('OPENROUTER_API_KEY is required for live Omega agents');
const directory = await createRunDirectory(runId);
const db = new DatabaseSync(join(directory, 'worker-lock.sqlite'));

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
  const line = JSON.stringify({ at: new Date().toISOString(), event, ...data });
  appendFileSync(join(directory, 'shift.ndjson'), line + '\n', { mode: 0o600 });
  console.log(line);
}

try {
  // The operating system releases this writer lock even if the process is killed.
  try {
    db.exec('PRAGMA busy_timeout = 0; BEGIN IMMEDIATE;');
  } catch (error) {
    if (error.errcode === 5) throw new Error('Another process is writing this shift', { cause: error });
    throw error;
  }
  const checkpointPath = join(directory, 'shift-plan.json');
  const parameters = { batchCount, interval, live, smoke: Boolean(values.smoke) };
  const savedPlan = await readJsonIfPresent(checkpointPath);
  const completedBatches = generateReport(directory).batches;
  if (!savedPlan && (values.resume || completedBatches)) {
    throw new Error('Cannot resume without the original shift plan');
  }
  const plan = savedPlan ?? { parameters, startedAt: Date.now() };
  if (JSON.stringify(plan.parameters) !== JSON.stringify(parameters) || !Number.isSafeInteger(plan.startedAt)) {
    throw new Error('Run settings must match the original shift plan');
  }
  if (!savedPlan) await writeJsonAtomically(checkpointPath, plan);
  log(savedPlan ? 'shift_resumed' : 'shift_started', { ...parameters, completedBatches });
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

  if (savedPlan && live) {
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
  db.close();
}
