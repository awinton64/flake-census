import { lstat, mkdir, readdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';

async function ensureDirectory(directory) {
  await mkdir(directory, { mode: 0o700 }).catch(error => {
    if (error.code !== 'EEXIST') throw error;
  });
  if (!(await lstat(directory)).isDirectory()) {
    throw new Error('Run storage must be a real directory');
  }
}

export async function createRunDirectory(mode) {
  const directories = { smoke: 'smoke', night: 'night', prototype: 'prototype' };
  if (!Object.hasOwn(directories, mode)) throw new Error('Unknown run mode');
  const base = join(await realpath(process.cwd()), 'runs');
  await ensureDirectory(base);
  const directory = join(base, directories[mode]);
  await ensureDirectory(directory);
  if (await realpath(directory) !== directory) {
    throw new Error('Run storage must stay inside the runs directory');
  }
  const files = await readdir(directory, { withFileTypes: true });
  if (files.some(file => !file.isFile())) {
    throw new Error('Run storage must contain only regular files');
  }
  return directory;
}
