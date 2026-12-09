#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process';
import { enableCompileCache } from 'node:module';
import { homedir } from 'node:os';
import path from 'node:path';
import { setFlagsFromString } from 'node:v8';

// Static imports compile before this module's body runs, so the rest of tf loads after the cache is on.
// Not Node's default under the shared tmpdir: a directory there made by another user is not writable.
enableCompileCache(path.join(process.env.XDG_CACHE_HOME || path.join(homedir(), '.cache'), 'twilightfactory', 'compile-cache'));

// An after_pull that failed partway leaves tf's packages half rebuilt, and the loop would crash on every start
// before it could pull or build again (#1176). So a loop that crashes, loading its code or on a tick, rebuilds first.
const rebuild = async () => {
  const command = (await import('./config.js').then(({ loadConfig }) => loadConfig(process.cwd())).catch(() => undefined))?.after_pull;
  if (!command) {
    return;
  }
  process.stderr.write(`tf: crashed; running after_pull: ${command}\n`);
  const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
  // The mod reads the loop's stdout for its lines, so the build's output goes to stderr.
  spawnSync('sh', ['-c', command], { cwd: root, stdio: ['ignore', 2, 2] });
};

const loop = process.argv[2] === 'run';
let crashed = false;
const crash = async (error: unknown) => {
  if (crashed) {
    return;
  }
  crashed = true;
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  await rebuild().catch(() => undefined);
  // biome-ignore lint/nursery/noProcessExit: the loop's timers never end, and a crashed loop must still exit.
  process.exit(1);
};

if (loop) {
  // V8 grows the young generation to 16 MB semi-spaces under the loop's churn, about 100 MB of RSS for 24 MB of live
  // heap, and when it grows depends on timing (#2373). Pinned at its first size, the loop stays near 110 MB.
  setFlagsFromString('--semi-space-growth-factor=1');
  process.on('uncaughtException', error => void crash(error));
  process.on('unhandledRejection', error => void crash(error));
}

try {
  await import('./main.js');
} catch (error) {
  if (!loop) {
    throw error;
  }
  await crash(error);
}
