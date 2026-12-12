import { execFile } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { afterAll, beforeAll } from 'vitest';
import { github, loopEnv, loopView, repos, spawnLoop } from './train-loop.ts';

const tfIn = (cwd: string, env: NodeJS.ProcessEnv, command: string) => promisify(execFile)(cli[0], [...cli.slice(1), command], { cwd, env });

// One `tf run` and fixture session for every test in a file, instead of a loop started in each (#3669). The loop starts
// in beforeAll and dies in afterAll. A test's `repos` pauses it and rebuilds its repo in place with git, and its
// `runLoop` points the session at the test's fixture, forgets the session's requests and resumes the loop, which then
// acts as a fresh loop would. Its `runLoop` takes only the fixture: the checkout is the one `repos` rebuilt.
export const sharedLoop = () => {
  const root = mkdtempSync(path.join(tmpdir(), 'tf-train-shared-'));
  const checkout = path.join(root, 'checkout');
  let shared: { env: NodeJS.ProcessEnv; log: string; spawned: ReturnType<typeof spawnLoop> } | undefined;
  let mod = false;
  const loop = () => {
    if (shared === undefined) {
      throw new Error("the shared loop didn't start: sharedLoop() must run at the top of the spec file");
    }
    return shared;
  };
  beforeAll(async () => {
    repos([], 'train', root);
    const fixture = github([]);
    const requests = await proxyRequests();
    const env = loopEnv(fixture.dir, requests.log, 2000, runtimeDir());
    shared = { env, log: requests.log, spawned: spawnLoop(checkout, env, () => mod) };
    // Paused until the first test's runLoop, once its socket answers.
    const until = Date.now() + 30_000;
    while (
      !(await tfIn(checkout, env, 'pause').then(
        () => true,
        () => false,
      ))
    ) {
      if (Date.now() > until) {
        throw new Error("the shared loop's socket never answered tf pause");
      }
      await sleep(200);
    }
  }, 60_000);
  afterAll(() => {
    shared?.spawned.child.kill('SIGKILL');
  });
  return {
    repos: async (pulls: number[], merge = 'train') => {
      await tfIn(checkout, loop().env, 'pause');
      return repos(pulls, merge, root);
    },
    runLoop: async (fixture: string, options: { mod?: boolean } = {}) => {
      const { env, log, spawned } = loop();
      proxyReset(log, fixture);
      mod = options.mod ?? false;
      const output = spawned.from(spawned.printed());
      await tfIn(checkout, env, 'resume');
      return loopView(checkout, env, log, output);
    },
  };
};
