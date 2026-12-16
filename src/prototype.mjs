import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { generateReport, runBatch } from './census.mjs';

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    'interval-ms': { type: 'string', default: '0' },
    'live-agents': { type: 'boolean', default: false },
  },
});
const [directory] = positionals;
const interval = Number(values['interval-ms']);
if (positionals.length !== 1 || !Number.isSafeInteger(interval) || interval < 0 || interval > 2_000_000) {
  throw new Error('Usage: node src/prototype.mjs <run-directory> [--interval-ms N] [--live-agents]');
}

const settings = {
  directory,
  batchCount: 3,
  samplesPerBatch: 8,
  batchesToRun: 1,
  cases: [
    { id: 'stable-control', failEvery: 0 },
    { id: 'seeded-every-3', failEvery: 3 },
    { id: 'seeded-every-7', failEvery: 7 },
  ],
};
function publish(event, fields) {
  process.stdout.write(JSON.stringify({ at: new Date().toISOString(), event, ...fields }) + '\n');
}

let batch;
do {
  batch = runBatch(settings);
  if (batch.batchesRun) publish('batch_committed', { index: batch.startBatch });
  if (batch.batchesCommitted < settings.batchCount) await sleep(interval);
} while (batch.batchesCommitted < settings.batchCount);

const totals = generateReport(directory);
publish('census', { totals });
if (values['live-agents']) {
  const { runOmegaAgents } = await import('./omega-agents.mjs');
  const result = await runOmegaAgents(totals, { apiKey: process.env.OPENROUTER_API_KEY });
  publish('omega_complete', result);
}
