import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { readJsonIfPresent, writeJsonAtomically } from '../src/shift-checkpoint.mjs';

test('distinguishes a missing checkpoint from a corrupt one', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'flake-checkpoint-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const checkpoint = join(directory, 'checkpoint.json');

  assert.equal(await readJsonIfPresent(checkpoint), null);
  await writeFile(checkpoint, '{');
  await assert.rejects(readJsonIfPresent(checkpoint), SyntaxError);
});

test('publishes report state atomically and removes a temporary file after failure', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'flake-checkpoint-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const checkpoint = join(directory, 'checkpoint.json');

  await writeJsonAtomically(checkpoint, { status: 'started' });
  assert.deepEqual(await readJsonIfPresent(checkpoint), { status: 'started' });
  await writeJsonAtomically(checkpoint, { status: 'completed', replay: 'duplicate-on-retry' });
  assert.deepEqual(await readJsonIfPresent(checkpoint), { status: 'completed', replay: 'duplicate-on-retry' });

  const blocked = join(directory, 'blocked');
  await mkdir(blocked);
  await assert.rejects(writeJsonAtomically(blocked, { status: 'started' }));
  assert.deepEqual((await readdir(directory)).sort(), ['blocked', 'checkpoint.json']);
});
