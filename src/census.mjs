import { randomUUID } from 'node:crypto';
import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  renameSync,
  readdirSync
} from 'node:fs';
import { join } from 'node:path';
import { isOwnedProbe, runOwnedProbe } from './seeded-fixture.mjs';

const MANIFEST_FILE = 'scenario.json';
const MANIFEST_VERSION = 1;
const BATCH_PREFIX = 'batch-';
const BATCH_SUFFIX = '.json';

function isPositiveInteger(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function isNonnegativeInteger(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function isNonemptyString(value) {
  return typeof value === 'string' && value.length > 0;
}

function deepEqual(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function batchFilename(index) {
  return BATCH_PREFIX + String(index).padStart(6, '0') + BATCH_SUFFIX;
}

function observe(case_, absoluteIndex) {
  const injectFault = case_.failEvery > 0 && absoluteIndex % case_.failEvery === 0;
  return case_.probe ? runOwnedProbe(case_.probe, injectFault) : !injectFault;
}

function normalizeCases(cases) {
  return cases.map(({ id, failEvery, probe }) => ({ id, failEvery, ...(probe ? { probe } : {}) }));
}

function validateRunBatch({ directory, batchCount, samplesPerBatch, batchesToRun, cases }) {
  if (!isNonemptyString(directory)) {
    throw new Error('directory must be a nonempty string');
  }
  if (!isPositiveInteger(batchCount) || batchCount > 1_000_000) {
    throw new Error('batchCount must be an integer between 1 and 1,000,000');
  }
  if (!isPositiveInteger(samplesPerBatch) || !Number.isSafeInteger(batchCount * samplesPerBatch)) {
    throw new Error('samplesPerBatch must produce a safe integer sample count');
  }
  if (batchesToRun !== undefined && !isPositiveInteger(batchesToRun)) {
    throw new Error('batchesToRun must be a positive integer');
  }
  if (!Array.isArray(cases) || cases.length === 0) {
    throw new Error('cases must be a nonempty array');
  }
  const seen = new Set();
  for (const c of cases) {
    if (!c || typeof c !== 'object') {
      throw new Error('each case must be an object');
    }
    if (!isNonemptyString(c.id)) {
      throw new Error('each case id must be a nonempty string');
    }
    if (seen.has(c.id)) {
      throw new Error('duplicate case id: ' + c.id);
    }
    seen.add(c.id);
    if (c.probe !== undefined && !isOwnedProbe(c.probe)) throw new Error('unknown owned probe: ' + c.probe);
    if (!isNonnegativeInteger(c.failEvery)) {
      throw new Error('failEvery must be a nonnegative integer');
    }
  }
}

function readManifest(directory) {
  const manifestPath = join(directory, MANIFEST_FILE);
  const text = readFileSync(manifestPath, 'utf-8');
  return JSON.parse(text);
}

function persistManifest(directory, batchCount, samplesPerBatch, cases) {
  const normalized = {
    version: MANIFEST_VERSION,
    batchCount,
    samplesPerBatch,
    cases: normalizeCases(cases)
  };
  let existing;
  try {
    existing = readManifest(directory);
  } catch (error) {
    if (error.code === 'ENOENT') {
      if (discoverCommittedBatches(directory).length > 0) {
        throw new Error('scenario manifest is missing from an existing batch history');
      }
      atomicWriteJson(directory, MANIFEST_FILE, normalized);
      return;
    }
    throw error;
  }
  if (existing.version !== MANIFEST_VERSION) {
    throw new Error('scenario manifest version mismatch');
  }
  const keys = ['batchCount', 'samplesPerBatch', 'cases'];
  for (const key of keys) {
    if (!deepEqual(existing[key], normalized[key])) {
      throw new Error('scenario immutability violation: ' + key + ' changed');
    }
  }
}

function discoverCommittedBatches(directory) {
  const entries = readdirSync(directory);
  const indices = [];
  for (const entry of entries) {
    if (!entry.startsWith(BATCH_PREFIX) || !entry.endsWith(BATCH_SUFFIX)) continue;
    const middle = entry.slice(BATCH_PREFIX.length, -BATCH_SUFFIX.length);
    if (!/^\d{6}$/.test(middle)) continue;
    indices.push(Number(middle));
  }
  indices.sort((a, b) => a - b);
  for (let i = 0; i < indices.length; i++) {
    if (indices[i] !== i) {
      throw new Error('batch history has a gap before batch ' + indices[i]);
    }
  }
  return indices;
}

function atomicWriteJson(directory, filename, value) {
  const filePath = join(directory, filename);
  const tmpFile = join(directory, '.tmp-' + randomUUID());
  writeFileSync(tmpFile, JSON.stringify(value, null, 2), { flag: 'wx', flush: true });
  renameSync(tmpFile, filePath);
}

function readCommittedBatch(directory, index, scenario) {
  const batch = JSON.parse(readFileSync(join(directory, batchFilename(index)), 'utf8'));
  const { cases, samplesPerBatch } = scenario;
  if (batch?.index !== index || !Array.isArray(batch.rows) || batch.rows.length !== cases.length * samplesPerBatch) {
    throw new Error('invalid committed batch ' + index);
  }
  for (const [position, row] of batch.rows.entries()) {
    const sampleIndex = index * samplesPerBatch + Math.floor(position / cases.length);
    if (row?.caseId !== cases[position % cases.length].id || row.sampleIndex !== sampleIndex || typeof row.pass !== 'boolean') {
      throw new Error('invalid observation in committed batch ' + index);
    }
  }
  return batch;
}

export function runBatch({ directory, batchCount, samplesPerBatch, batchesToRun, cases }) {
  validateRunBatch({ directory, batchCount, samplesPerBatch, batchesToRun, cases });
  mkdirSync(directory, { recursive: true });
  persistManifest(directory, batchCount, samplesPerBatch, cases);

  const committed = discoverCommittedBatches(directory);
  const startBatch = committed.length;
  if (startBatch > batchCount) {
    throw new Error('committed batches exceed scenario batchCount');
  }
  for (const index of committed) readCommittedBatch(directory, index, { cases, samplesPerBatch });
  const remaining = batchCount - startBatch;
  const toRun = batchesToRun === undefined ? remaining : Math.min(batchesToRun, remaining);

  let batchesRun = 0;
  for (let b = startBatch; b < startBatch + toRun; b++) {
    const rows = [];
    for (let s = 0; s < samplesPerBatch; s++) {
      const absoluteIndex = b * samplesPerBatch + s;
      for (const c of cases) {
        rows.push({
          caseId: c.id,
          sampleIndex: absoluteIndex,
          pass: observe(c, absoluteIndex)
        });
      }
    }
    atomicWriteJson(directory, batchFilename(b), { index: b, rows });
    batchesRun++;
  }

  return {
    directory,
    batchCount,
    samplesPerBatch,
    batchesCommitted: startBatch + batchesRun,
    batchesRun,
    startBatch,
    cases: normalizeCases(cases)
  };
}

export function generateReport(directory) {
  if (!isNonemptyString(directory)) {
    throw new Error('directory must be a nonempty string');
  }
  let committed;
  try {
    committed = discoverCommittedBatches(directory);
  } catch (error) {
    if (error.code === 'ENOENT') {
      return { batches: 0, totalSamples: 0, totalPasses: 0, totalFailures: 0, cases: {} };
    }
    throw error;
  }
  const scenario = committed.length > 0 ? readManifest(directory) : null;
  const caseTotals = Object.create(null);
  let totalSamples = 0;
  let totalPasses = 0;
  let totalFailures = 0;
  for (const index of committed) {
    const { rows } = readCommittedBatch(directory, index, scenario);
    for (const row of rows) {
      const cid = row.caseId;
      if (!caseTotals[cid]) caseTotals[cid] = { passes: 0, failures: 0, total: 0 };
      caseTotals[cid].total++;
      totalSamples++;
      if (row.pass) {
        caseTotals[cid].passes++;
        totalPasses++;
      } else {
        caseTotals[cid].failures++;
        totalFailures++;
      }
    }
  }
  return {
    batches: committed.length,
    totalSamples,
    totalPasses,
    totalFailures,
    cases: caseTotals
  };
}
