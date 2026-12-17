import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const shift = fileURLToPath(new URL('../src/shift.mjs', import.meta.url));
const pauseAfterFirstBatch = `
  import { syncBuiltinESMExports } from 'node:module';
  import timers from 'node:timers/promises';
  const sleep = timers.setTimeout;
  let calls = 0;
  timers.setTimeout = (...args) => calls++ === 0 ? sleep(...args) : sleep(60_000);
  syncBuiltinESMExports();
`;

function startShift(cwd, pause = false, extraArgs = []) {
  const preload = 'data:text/javascript,' + encodeURIComponent(pauseAfterFirstBatch);
  const flags = pause ? ['--import', preload] : [];
  const child = spawn(process.execPath, [...flags, shift, '--smoke', ...extraArgs], { cwd });
  const events = [];
  const lines = createInterface({ input: child.stdout });
  lines.on('line', line => events.push(JSON.parse(line)));
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', data => { stderr += data; });
  const finished = once(child, 'close').then(([code, signal]) => ({ code, signal, events, stderr }));
  return { child, lines, finished };
}

test('rejects a second writer and resumes with the same command after SIGKILL', { timeout: 10_000 }, async t => {
  const parent = await mkdtemp(join(tmpdir(), 'flake-restart-'));
  const directory = join(parent, 'runs', 'smoke');
  const first = startShift(parent, true);
  t.after(async () => {
    first.child.kill('SIGKILL');
    await first.finished;
    await rm(parent, { recursive: true, force: true });
  });
  const committed = (async () => {
    for await (const line of first.lines) {
      if (JSON.parse(line).event === 'batch_committed') return true;
    }
    return false;
  })();
  assert.equal(await committed, true);
  const batchPath = join(directory, 'batch-000000.json');
  const planPath = join(directory, 'shift-plan.json');
  const firstBatch = await readFile(batchPath);
  const firstPlan = await readFile(planPath);

  const concurrent = await startShift(parent).finished;
  assert.equal(concurrent.code, 1);
  assert.match(concurrent.stderr, /another process is writing this shift/i);
  first.child.kill('SIGKILL');
  assert.equal((await first.finished).signal, 'SIGKILL');

  const resumed = await startShift(parent).finished;
  assert.equal(resumed.code, 0, resumed.stderr);
  assert.equal(resumed.events[0].event, 'shift_resumed');
  assert.equal(resumed.events[0].completedBatches, 1);
  assert.deepEqual(resumed.events.filter(row => row.event === 'batch_committed').map(row => row.index), [1, 2]);
  assert.equal(resumed.events.at(-1).event, 'shift_finished');
  assert.deepEqual(await readFile(batchPath), firstBatch);
  assert.deepEqual(await readFile(planPath), firstPlan);
  const durableEvents = (await readFile(join(directory, 'shift.ndjson'), 'utf8'))
    .trimEnd().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(durableEvents.map(row => row.event), [
    'shift_started', 'batch_committed', 'shift_resumed', 'batch_committed', 'batch_committed', 'shift_finished',
  ]);
});

test('keeps CLI runs inside real run directories without following links', async t => {
  const parent = await mkdtemp(join(tmpdir(), 'flake-path-'));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const invalid = await startShift(parent, false, ['unexpected-argument']).finished;
  assert.equal(invalid.code, 1);
  assert.match(invalid.stderr, /unexpected argument/i);

  const base = join(parent, 'runs');
  const outside = join(parent, 'outside');
  await mkdir(outside);
  await symlink(outside, base);
  const linkedBase = await startShift(parent).finished;
  assert.equal(linkedBase.code, 1);
  assert.match(linkedBase.stderr, /must be a real directory/i);

  await rm(base);
  await mkdir(base);
  const directory = join(base, 'smoke');
  await symlink(outside, directory);
  const linkedRun = await startShift(parent).finished;
  assert.equal(linkedRun.code, 1);
  assert.match(linkedRun.stderr, /must be a real directory/i);

  await rm(directory);
  await mkdir(directory);
  await symlink(join(outside, 'lock.sqlite'), join(directory, 'worker-lock.sqlite'));
  const fileLink = await startShift(parent).finished;
  assert.equal(fileLink.code, 1);
  assert.match(fileLink.stderr, /only regular files/i);
});

test('runs the original prototype in its own workspace and preserves completed batches', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'flake-prototype-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const prototype = fileURLToPath(new URL('../src/prototype.mjs', import.meta.url));
  const run = () => spawnSync(process.execPath, [prototype], { cwd, encoding: 'utf8' });

  const first = run();
  assert.equal(first.status, 0, first.stderr);
  const firstEvents = first.stdout.trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(firstEvents.filter(row => row.event === 'batch_committed').map(row => row.index), [0, 1, 2]);
  assert.equal(firstEvents.at(-1).totals.totalSamples, 72);
  const firstBatch = join(cwd, 'runs', 'prototype', 'batch-000000.json');
  const contents = await readFile(firstBatch);

  const second = run();
  assert.equal(second.status, 0, second.stderr);
  const resumed = JSON.parse(second.stdout);
  assert.equal(resumed.event, 'census');
  assert.deepEqual(resumed.totals, firstEvents.at(-1).totals);
  assert.deepEqual(await readFile(firstBatch), contents);
});
