import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { generateReport, runBatch } from '../src/census.mjs';

function scenario(t) {
  const directory = mkdtempSync(join(tmpdir(), 'flake-census-qa-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return { directory, batchCount: 3, samplesPerBatch: 4, cases: [
    { id: 'stable', failEvery: 0 },
    { id: 'seeded', failEvery: 3 },
  ] };
}

function batches(directory) {
  return readdirSync(directory).filter(name => /^batch-[0-9]+\.json$/.test(name)).sort();
}

test('writes a bounded prefix and resumes without replacing committed data', t => {
  const settings = scenario(t);
  runBatch({ ...settings, batchesToRun: 1 });
  const first = batches(settings.directory);
  assert.equal(first.length, 1);
  const firstPath = join(settings.directory, first[0]);
  const originalBytes = readFileSync(firstPath);
  runBatch(settings);
  assert.equal(batches(settings.directory).length, 3);
  assert.deepEqual(readFileSync(firstPath), originalBytes);
  const report = generateReport(settings.directory);
  assert.equal(report.batches, 3);
  assert.equal(report.totalSamples, 24);
  assert.equal(report.totalFailures, 4);
});

test('rejects a changed scenario without writing or replacing anything', t => {
  const settings = scenario(t);
  runBatch({ ...settings, batchesToRun: 1 });
  const path = join(settings.directory, 'scenario.json');
  const originalBytes = readFileSync(path);
  assert.throws(() => runBatch({ ...settings, samplesPerBatch: 5 }));
  assert.deepEqual(readFileSync(path), originalBytes);
  assert.equal(batches(settings.directory).length, 1);
});

test('refuses corrupt manifest and reports it without overwriting', t => {
  const settings = scenario(t);
  const path = join(settings.directory, 'scenario.json');
  writeFileSync(path, '{unfinished');
  assert.throws(() => runBatch(settings));
  assert.equal(readFileSync(path, 'utf8'), '{unfinished');
  assert.equal(batches(settings.directory).length, 0);
});

test('refuses a gap in persisted history without inventing a replacement', t => {
  const settings = scenario(t);
  runBatch(settings);
  const path = join(settings.directory, batches(settings.directory)[1]);
  unlinkSync(path);
  assert.throws(() => runBatch(settings));
  assert.equal(existsSync(path), false);
});

test('rejects duplicate fixture case identifiers', t => {
  const settings = scenario(t);
  assert.throws(() => runBatch({ ...settings, cases: [settings.cases[0], settings.cases[0]] }));
});

test('writes globally distinct indices and stable case totals', t => {
  const settings = scenario(t);
  runBatch(settings);
  const rows = batches(settings.directory).flatMap(name => JSON.parse(readFileSync(join(settings.directory, name))).rows);
  assert.equal(rows.length, 24);
  const stable = rows.filter(row => (row.caseId ?? row.id) === 'stable');
  assert.equal(stable.length, 12);
  assert.equal(new Set(stable.map(row => row.sampleIndex ?? row.index)).size, 12);
  assert.equal(stable.every(row => row.pass ?? row.passed), true);
  const seeded = rows.filter(row => (row.caseId ?? row.id) === 'seeded');
  assert.equal(seeded.filter(row => !(row.pass ?? row.passed)).length, 4);
});

test('refuses an invalid committed batch file before adding new observations', t => {
  const settings = scenario(t);
  runBatch({ ...settings, batchesToRun: 1 });
  const file = join(settings.directory, batches(settings.directory)[0]);
  writeFileSync(file, '{"index":0,"rows":[]}');
  assert.throws(() => runBatch(settings), /invalid committed batch/);
  assert.equal(batches(settings.directory).length, 1);
});

test('does not reconstruct a missing manifest on top of existing batches', t => {
  const settings = scenario(t);
  runBatch({ ...settings, batchesToRun: 1 });
  const path = join(settings.directory, 'scenario.json');
  unlinkSync(path);
  assert.throws(() => runBatch(settings), /manifest is missing/);
  assert.equal(existsSync(path), false);
});

test('treats fixture identifiers that match object properties as plain data', t => {
  const settings = scenario(t);
  runBatch({ ...settings, cases: [{ id: 'constructor', failEvery: 0 }, { id: '__proto__', failEvery: 0 }] });
  const report = generateReport(settings.directory);
  assert.equal(report.cases.constructor.passes, 12);
  assert.equal(report.cases.__proto__.passes, 12);
});
