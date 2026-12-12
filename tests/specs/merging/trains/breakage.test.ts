/**
 * Trains when something breaks (#2379): a build git can't finish, a `train` branch or pull request removed by hand,
 * GitHub failing or stalling mid-tick, and tf restarting while a train tests. Each spec starts tf on a repo whose
 * origin is a local bare repo and watches only what tf pushes there, what it sends GitHub, and what its pane shows.
 */
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { describe, expect, vi } from 'vitest';
import { branch, contains, env, fixture, git, listed, moveMain, opened, pushed, pushTrain, repo, TRAIN_PR, trainRepo } from './train-harness.ts';

// The origin's update hook logs each ref a push changes, in order, and refuses the ref named in `locked`, as a
// server-side rule would.
const watchPushes = (origin: string) => {
  const log = path.join(origin, 'pushes.log');
  const locked = path.join(origin, 'locked');
  const hook = path.join(origin, 'hooks', 'update');
  writeFileSync(
    hook,
    ['#!/bin/sh', `if [ -f '${locked}' ] && [ "$1" = "$(cat '${locked}')" ]; then echo "$1 is locked" >&2; exit 1; fi`, `echo "$1 $3" >> '${log}'`, ''].join(
      '\n',
    ),
    { mode: 0o755 },
  );
  return {
    pushes: () =>
      existsSync(log)
        ? readFileSync(log, 'utf8')
            .trim()
            .split('\n')
            .map(line => line.split(' ')[0]?.replace('refs/heads/', '') ?? '')
        : [],
    lock: (ref: string) => writeFileSync(locked, ref),
    unlock: () => rmSync(locked, { force: true }),
  };
};

const runsPath = (sha: string) => `repos/${repo}/actions/workflows/train-tests.yml/runs?head_sha=${sha}`;

const runsOf = (sha: string, status: 'in_progress' | 'completed', conclusion: 'failure' | null = null) => ({
  total_count: 1,
  workflow_runs: [
    {
      id: 7,
      status,
      conclusion,
      head_sha: sha,
      head_branch: 'train',
      display_title: 'Train',
      html_url: `https://github.com/${repo}/actions/runs/7`,
      created_at: '2099-01-01T01:00:00Z',
      run_started_at: '2099-01-01T01:00:00Z',
      updated_at: '2099-01-01T01:00:00Z',
    },
  ],
});

// How many reads tf has sent GitHub of `fixturePath`: its path, and each of its query params among the request's.
const reads = (log: string, fixturePath: string) => {
  const [want = '', query = ''] = fixturePath.split('?');
  const params = [...new URLSearchParams(query)];
  return requestLog(log).filter(({ method, url }) => {
    const { pathname, searchParams } = new URL(url);
    return method === 'GET' && pathname === `/${want}` && params.every(([key, value]) => searchParams.get(key) === value);
  }).length;
};

const waitForReads = (log: string, prefix: string, count: number) =>
  vi.waitFor(
    () => {
      const seen = reads(log, prefix);
      if (seen < count) {
        throw new Error(`${seen} of ${count} reads of ${prefix}`);
      }
    },
    { timeout: 15_000, interval: 100 },
  );

const trainOpened = (log: string) => opened(log).filter(({ head }) => head === 'train');

// Train's merges since main: their first parent on main, and the heads merged in.
const ridersOf = (origin: string, main: string, train: string) => {
  const merges = git(origin, 'rev-list', '--first-parent', '--merges', `${main}..${train}`).split('\n').filter(Boolean);
  return merges.map(merge => git(origin, 'rev-parse', `${merge}^2`)).toSorted();
};

/** A build that git can't finish, for a reason other than a conflict, fails loudly and leaves no wrong train (#1905, #2379). */
describe.skip('A train build git cannot finish', () => {
  /**
   * A merge commit git refuses to write, here because the signer fails, used to leave every pull request out and push
   * main's head as the train (#1905). tf must push nothing, open nothing, say why in its pane, and build the train once
   * git can sign again.
   */
  test('A merge that fails without a conflict pushes no train, opens no pull request, shows the error, and builds once it merges', async ({ terminal }) => {
    const { cwd, origin, main, heads } = trainRepo([12]);
    const { pushes } = watchPushes(origin);
    git(cwd, 'config', 'commit.gpgsign', 'true');
    git(cwd, 'config', 'gpg.format', 'openpgp');
    git(cwd, 'config', 'gpg.program', 'false');
    const requests = await proxyRequests();
    const { term } = await startTf(terminal, { fixture: fixture(heads), log: requests.log, cwd, env });

    await expectTerminal(term.getByText(/tf: train: .*git merge/)).toBeVisible({ timeout: 15_000 });
    expect(pushes()).not.toContain('train');
    expect(trainOpened(requests.log)).toEqual([]);

    git(cwd, 'config', 'commit.gpgsign', 'false');
    const train = await pushed(origin, 'train');
    expect(ridersOf(origin, main, train)).toEqual([heads.get(12)]);
    await vi.waitFor(() => expect(trainOpened(requests.log)).not.toEqual([]), { timeout: 15_000 });
  }, 45_000);

  /**
   * The origin can refuse the push of `train`, as a server-side rule does. tf must then open no train pull request,
   * since it would test nothing tf built, show the refusal in its pane, and push and open the train once it's allowed.
   */
  test('A refused push of train opens no pull request, shows the error, and the train lands on origin once pushes are allowed', async ({ terminal }) => {
    const { cwd, origin, main, heads } = trainRepo([12, 15]);
    const { pushes, lock, unlock } = watchPushes(origin);
    lock('refs/heads/train');
    const requests = await proxyRequests();
    const { term } = await startTf(terminal, { fixture: fixture(heads), log: requests.log, cwd, env });

    await expectTerminal(term.getByText(/tf: train: .*git push/)).toBeVisible({ timeout: 15_000 });
    expect(branch(origin, 'train')).toBe('');
    expect(trainOpened(requests.log)).toEqual([]);

    unlock();
    const train = await pushed(origin, 'train');
    expect(pushes()).toContain('train');
    expect(ridersOf(origin, main, train)).toEqual([...heads.values()].toSorted());
    await vi.waitFor(() => expect(trainOpened(requests.log)).not.toEqual([]), { timeout: 15_000 });
  }, 45_000);
});

/** A train branch or train pull request removed by hand: tf starts over from main, as nothing is stored (#2379). */
describe.skip('A train removed by hand', () => {
  /**
   * Deleting `train` while its pull request is open closes that pull request on GitHub. The heads it carried are still
   * open, so tf must build a new train from main with them and open a new pull request, not wait on the gone one.
   */
  test('With train deleted and its pull request closed mid-run, it builds a new train from main and opens a new pull request', async ({ terminal }) => {
    const { cwd, origin, main, heads } = trainRepo([12, 15]);
    const train = pushTrain(cwd, main, heads);
    const requests = await proxyRequests();
    await startTf(terminal, {
      fixture: fixture(heads, { train, runs: { [train]: { status: 'in_progress' } } }),
      log: requests.log,
      cwd,
      env,
    });
    await waitForReads(requests.log, runsPath(train), 2);
    expect(trainOpened(requests.log)).toEqual([]);

    git(origin, 'update-ref', '-d', 'refs/heads/train');
    proxyEnv(fixture(heads), requests.log);

    const rebuilt = await pushed(origin, 'train');
    expect(ridersOf(origin, main, rebuilt)).toEqual([...heads.values()].toSorted());
    await vi.waitFor(() => expect(trainOpened(requests.log)).toContainEqual(expect.objectContaining({ head: 'train', base: 'main' })), {
      timeout: 15_000,
    });
  }, 45_000);

  /**
   * Closing the train pull request by hand leaves `train` on origin, built on an older main. tf must not take that
   * branch as a train: it builds a new one on the current main and opens a new pull request for it.
   */
  test('With the train pull request closed and train left behind, it builds a new train on the current main and opens a pull request', async ({ terminal }) => {
    const { cwd, origin, main, heads } = trainRepo([12, 15]);
    const stale = pushTrain(cwd, main, heads);
    const current = moveMain(cwd);
    const requests = await proxyRequests();
    await startTf(terminal, { fixture: fixture(heads), log: requests.log, cwd, env });

    const rebuilt = await pushed(origin, 'train', head => head !== stale && contains(origin, current, head));
    expect(ridersOf(origin, current, rebuilt)).toEqual([...heads.values()].toSorted());
    await vi.waitFor(() => expect(trainOpened(requests.log)).toContainEqual(expect.objectContaining({ head: 'train', base: 'main' })), {
      timeout: 15_000,
    });
  }, 45_000);
});

/**
 * GitHub failing or stalling in the middle of a tick (#2379): an error is not an answer, so tf must not split or
 * build on it, and must act on what GitHub says once it answers again.
 */
describe.skip('GitHub failing mid-tick', () => {
  /**
   * A failed train of two pull requests must split into two fix trains. If tf read a 500 on the open pull request
   * list as "no train", it would rebuild `train` first. So the first thing tf pushes must be a half, `split-40-a` or
   * `split-40-b`.
   */
  test('With the open pull request list answering 500 twice, it splits the failed train once GitHub answers, pushing no train first', async ({ terminal }) => {
    const { cwd, origin, main, heads } = trainRepo([12, 15]);
    const train = pushTrain(cwd, main, heads);
    const { pushes } = watchPushes(origin);
    const pulls = [...[...heads].map(([number, sha]) => listed(number, `issue-${number}`, sha)), listed(TRAIN_PR, 'train', train, true)];
    const list = `repos/${repo}/pulls?state=open`;
    const requests = await proxyRequests();
    await startTf(terminal, {
      fixture: fixture(heads, {
        train,
        failed: '2099-01-01T01:00:00Z',
        files: {
          [`${list}@1.500.json`]: { message: 'Server Error' },
          [`${list}@2.500.json`]: { message: 'Server Error' },
          [`${list}@3.json`]: pulls,
        },
      }),
      log: requests.log,
      cwd,
      env,
    });

    await pushed(origin, 'split-40-a');
    await pushed(origin, 'split-40-b');
    expect(pushes()[0]).toMatch(/^split-40-/);
    expect(reads(requests.log, list)).toBeGreaterThanOrEqual(3);
    expect(trainOpened(requests.log)).toEqual([]);
  }, 45_000);

  /**
   * A rate limit on the read of the train's run says nothing about the run. Read as a cancelled run, it would rebuild
   * `train`. tf must wait out the limit, then split the failed train, pushing fix trains first.
   */
  test('With the train run read rate limited twice, it waits and splits the failed train once GitHub answers, pushing no train first', async ({ terminal }) => {
    const { cwd, origin, main, heads } = trainRepo([12, 15]);
    const train = pushTrain(cwd, main, heads);
    const { pushes } = watchPushes(origin);
    const reset = String(Math.ceil(Date.now() / 1000) + 4);
    const limited = { 'x-ratelimit-limit': '5000', 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': reset };
    const runs = runsPath(train);
    const requests = await proxyRequests();
    await startTf(terminal, {
      fixture: fixture(heads, {
        train,
        files: {
          [`${runs}@1.403.json`]: { message: 'API rate limit exceeded' },
          [`${runs}@1.403.headers.json`]: limited,
          [`${runs}@2.403.json`]: { message: 'API rate limit exceeded' },
          [`${runs}@2.403.headers.json`]: limited,
          [`${runs}@3.json`]: runsOf(train, 'completed', 'failure'),
        },
      }),
      log: requests.log,
      cwd,
      env,
    });

    await pushed(origin, 'split-40-a');
    await pushed(origin, 'split-40-b');
    expect(pushes()[0]).toMatch(/^split-40-/);
    expect(reads(requests.log, runs)).toBeGreaterThanOrEqual(3);
    expect(trainOpened(requests.log)).toEqual([]);
  }, 45_000);

  /**
   * A GitHub call that never answers used to hold every later train tick, so no train was built for hours without a
   * word (#2383). With a short tick bound, tf must say the tick did not finish and build the train on a later tick.
   */
  test('A tick hung on a GitHub read shows that the tick did not finish, and a later tick builds the train', async ({ terminal }) => {
    const { cwd, origin, main, heads } = trainRepo([12]);
    const rules = `repos/${repo}/rulesets`;
    const requests = await proxyRequests();
    const { term } = await startTf(terminal, {
      fixture: fixture(heads, {
        files: {
          [`${rules}@1.json`]: [{ id: 1, name: 'main' }],
          [`${rules}@1.delay.json`]: 120_000,
          [`${rules}@2.json`]: [{ id: 1, name: 'main' }],
        },
      }),
      log: requests.log,
      cwd,
      // A stall shorter than the bound, so the next tick sends its own read instead of sharing the hung one.
      env: { ...env, TF_TRAIN_TICK_MS: '2000', TF_GITHUB_STALL_MS: '1000' },
    });

    await expectTerminal(term.getByText(/tf: train: tick did not finish/)).toBeVisible({ timeout: 15_000 });
    const train = await pushed(origin, 'train');
    expect(ridersOf(origin, main, train)).toEqual([heads.get(12)]);
  }, 45_000);
});

/** tf stores nothing, so a restart mid-train derives the same train from git and GitHub and leaves it be (#2379). */
describe.skip('tf restarting mid-train', () => {
  /**
   * With the train's run in progress, a tf killed and started again must find the train it built and wait on its run:
   * no push to origin, no new pull request, no second auto-merge, while it ticks.
   */
  test('A tf started again while the train tests neither rebuilds the train nor opens or arms a pull request', async ({ terminal }) => {
    const { cwd, origin, main, heads } = trainRepo([12, 15]);
    const train = pushTrain(cwd, main, heads);
    const { pushes } = watchPushes(origin);
    const runs = runsPath(train);
    const requests = await proxyRequests();
    const options = { fixture: fixture(heads, { train, runs: { [train]: { status: 'in_progress' } } }), log: requests.log, cwd, env };

    const first = await startTf(terminal, options);
    await waitForReads(requests.log, runs, 2);
    first.term.kill();
    const before = reads(requests.log, runs);

    await startTf(terminal, options);
    await waitForReads(requests.log, runs, before + 3);

    expect(branch(origin, 'train')).toBe(train);
    expect(pushes()).toEqual([]);
    expect(opened(requests.log)).toEqual([]);
    expect(requestLog(requests.log).filter(({ url, body }) => url.endsWith('/graphql') && body.includes(`PR_${TRAIN_PR}`))).toEqual([]);
  }, 45_000);
});
