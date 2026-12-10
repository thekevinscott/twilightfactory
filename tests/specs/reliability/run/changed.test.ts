/**
 * `tf run` says when GitHub moved. The Claude Code mod follows its journal and refreshes on each `changed:` line (#670).
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, expect, test } from 'vitest';

const started: ChildProcess[] = [];
afterEach(() => {
  for (const child of started.splice(0)) {
    child.kill('SIGKILL');
  }
});

/** A new open issue list from GitHub prints a new `changed: issues` line, so the pane refreshes without polling of its own (#670). */
test('tf run prints changed: issues each time GitHub answers a different open issue list', async () => {
  const { log } = await proxyRequests();
  const env = { ...process.env, ...proxyEnv('pr-pane/fading', log), GH_TOKEN: 'gho_run', TF_WATCH_MS: '200', XDG_RUNTIME_DIR: runtimeDir() };
  const child = spawn(cli[0], [...cli.slice(1), 'run'], { cwd: gitRepo(), env, stdio: ['ignore', 'pipe', 'pipe'] });
  started.push(child);
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => {
    output += chunk.toString();
  });
  const changes = () => output.match(/^changed: issues$/gm)?.length ?? 0;
  await expect.poll(changes, { timeout: 15_000 }).toBeGreaterThan(0);
  await sleep(1000);
  const before = changes();
  proxyEnv('pr-pane/fading-merged', log);
  await expect.poll(changes, { timeout: 10_000 }).toBeGreaterThan(before);
}, 30_000);
