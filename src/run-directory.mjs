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

export async function createRunDirectory(runId) {
  if (typeof runId !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/u.test(runId) || runId.toLowerCase() === 'evidence') {
    throw new Error('Run ID must be 1 to 64 letters, digits, hyphens or underscores and start with a letter or digit. Evidence is reserved.');
  }
  const base = join(await realpath(process.cwd()), 'runs');
  await ensureDirectory(base);
  const directory = join(base, runId);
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
