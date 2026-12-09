/**
 * `tf run` coalesces bursts of GitHub changes. Each `changed:` line makes the Claude Code mod read all of GitHub again in a new process, with no ETags (#1139).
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

/** Ten changes over two seconds, as when issues are filed and labeled at once, must cost at most two rereads, not one per change (#1139). */
test('tf run folds a burst of open issue list changes into a few changed: issues lines', async () => {
  const { log } = await proxyRequests();
  const env = { ...process.env, ...proxyEnv('pr-pane/fading', log), GH_TOKEN: 'gho_run_burst', TF_WATCH_MS: '200', XDG_RUNTIME_DIR: runtimeDir() };
  const child = spawn(cli[0], [...cli.slice(1), 'run'], { cwd: gitRepo(), env, stdio: ['ignore', 'pipe', 'pipe'] });
  started.push(child);
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => {
    output += chunk.toString();
  });
  const changes = () => output.match(/^changed: issues$/gm)?.length ?? 0;
  await expect.poll(changes, { timeout: 15_000 }).toBeGreaterThan(0);
  await sleep(3000);
  const before = changes();
  // Ten changes over two seconds, each one watch apart or more.
  for (let flip = 0; flip < 10; flip += 1) {
    proxyEnv(flip % 2 === 0 ? 'pr-pane/fading-merged' : 'pr-pane/fading', log);
    await sleep(200);
  }
  await sleep(500);
  expect(changes() - before).toBeLessThanOrEqual(2);
}, 30_000);
