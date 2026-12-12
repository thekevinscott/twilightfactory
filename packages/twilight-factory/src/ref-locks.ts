import { execFile } from 'node:child_process';
import { readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

// A git process killed without a chance to clean up, by SIGKILL or the OOM killer, leaves its ref lock behind, and
// every later fetch that updates that ref fails on it (#3633). A live update holds its lock for well under a second.
const STALE_MS = 10 * 60_000;

const lockFiles = async (gitDir: string) => {
  const refs = await readdir(path.join(gitDir, 'refs'), { recursive: true }).catch(() => [] as string[]);
  return [...refs.filter(name => name.endsWith('.lock')).map(name => path.join(gitDir, 'refs', name)), path.join(gitDir, 'packed-refs.lock')];
};

export const clearStaleRefLocks = async (cwd: string, now = Date.now()) => {
  const gitDir = (
    await promisify(execFile)('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd }).catch(() => ({ stdout: '' }))
  ).stdout.trim();
  if (!gitDir) {
    return;
  }
  const files = await lockFiles(gitDir);
  for (const file of files) {
    const modified = await stat(file).then(
      ({ mtimeMs }) => mtimeMs,
      () => now,
    );
    if (now - modified > STALE_MS) {
      await rm(file, { force: true });
    }
  }
};
