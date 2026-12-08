#!/usr/bin/env node
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { enableCompileCache } from 'node:module';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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

// With run_from = "green", the loop runs from the build of main's last green commit in .worktrees/green, so a bad
// merge can't stop the loop that tests main (#1698). That build's own cli finds itself here and runs the loop.
const greenBuild = async () => {
  const config = await import('./config.js').then(({ loadConfig }) => loadConfig(process.cwd())).catch(() => undefined);
  if (config?.run_from !== 'green') {
    return;
  }
  const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
  const green = path.join(root, '.worktrees/green/packages/twilight-factory/dist/cli.js');
  return existsSync(green) && realpathSync(green) !== realpathSync(fileURLToPath(import.meta.url)) ? green : undefined;
};

const handOff = async (green: string) => {
  const child = spawn(process.execPath, [green, ...process.argv.slice(2)], { stdio: 'inherit' });
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) {
    process.on(signal, () => child.kill(signal));
  }
  const code = await new Promise<number>(resolve => {
    child.on('exit', status => resolve(status ?? 1));
  });
  // biome-ignore lint/nursery/noProcessExit: the loop runs in the child; its exit code tells systemd whether to restart.
  process.exit(code);
};

const greenCli = loop ? await greenBuild().catch(() => undefined) : undefined;
if (greenCli) {
  await handOff(greenCli);
}

if (loop) {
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
