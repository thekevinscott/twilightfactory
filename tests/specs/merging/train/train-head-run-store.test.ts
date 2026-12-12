/**
 * The train tick reads each open train's run from tf's local copy of every Actions run, `.twilightfactory/runs/`, not from
 * GitHub on every tick (#3387, #3273). Driven through `tf run` against a local origin and fixture GitHub (#2370).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { buildBranch, feeder, fixTrains, github, pathOf, repo, repos, runLoop, type Sent } from './train-loop.ts';

// gh's own polls name the event path in the header the proxy logs (#1396).
const onEventPath = (request: Sent) => (request as Sent & { headers?: Record<string, string> }).headers?.['x-tf-path'] === 'event';

// A failed "Train tests" run on `sha`, as tf's copy of the runs keeps it (#2688).
const storeTrainRun = (checkout: string, id: number, sha: string) => {
  const dir = path.join(checkout, '.twilightfactory', 'runs');
  mkdirSync(dir, { recursive: true });
  const run = {
    id,
    workflow: 'train-tests.yml',
    name: 'Train tests',
    title: 'Train tests',
    event: 'pull_request',
    branch: 'train',
    sha,
    status: 'completed',
    conclusion: 'failure',
    attempt: 1,
    pullRequests: [40],
    createdAt: '2026-12-02T00:00:00Z',
    startedAt: '2026-12-02T00:00:00Z',
    updatedAt: '2026-12-02T00:10:00Z',
    url: `https://github.com/${repo}/actions/runs/${id}`,
    jobs: [],
  };
  writeFileSync(path.join(dir, `${id}.json`), `${JSON.stringify(run, null, 2)}\n`);
};

/**
 * GitHub lists no run for the train's head; only the store holds its failed run. The train still splits, and the tick
 * never reads the runs on that head itself. gh's own watch of a running train's progress, on the event path, may (#2954).
 */
test.skip("A train splits on its failed run from the store, with no GitHub read of its head's runs", async () => {
  const { origin, author, checkout, heads } = repos([12, 15]);
  const train = buildBranch(author, 'train', [12, 15], heads);
  storeTrainRun(checkout, 902, train);
  const fixture = github([feeder(12, heads[12] ?? ''), feeder(15, heads[15] ?? ''), { number: 40, ref: 'train', sha: train, autoMerge: true }]);
  const loop = await runLoop(checkout, fixture.dir);
  await expect.poll(() => fixTrains(origin), { timeout: 30_000 }).toEqual(['split-40-a', 'split-40-b']);
  const headReads = loop
    .sent()
    .filter(
      request => pathOf(request) === '/actions/workflows/train-tests.yml/runs' && request.url.includes(`head_sha=${train}`) && onEventPath(request) === false,
    );
  expect(headReads).toEqual([]);
}, 90_000);
