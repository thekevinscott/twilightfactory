/** A state answer from tf's loop says when its snapshot was built (#1238). The spec reads it with `tf state --json` (#2370). */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';

/** A read may answer with an earlier snapshot, so the answer carries `builtAt` and the screen can tell how old it is (#1238). */
test.skip("tf's loop answers a state read with the time its snapshot was built", async () => {
  const before = Date.now();
  const cwd = gitRepo();
  const { log } = await proxyRequests();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('pr-pane/recent', log), GH_TOKEN: 'gho_state_built_at' });
  const { stdout } = await promisify(execFile)(cli[0], [...cli.slice(1), 'state', '--json'], { cwd, env, encoding: 'utf8' });
  const builtAt = Date.parse(String(JSON.parse(stdout).builtAt));
  expect(builtAt).toBeGreaterThanOrEqual(before - 1000);
  expect(builtAt).toBeLessThanOrEqual(Date.now());
}, 30_000);
