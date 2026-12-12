/**
 * What tf does with the culprit of a failed train, seen from outside (#2379): which agent it starts and with what task,
 * and what it pushes to the repo's origin and sends GitHub. tf's loop runs under a stand-in for Claude Code, so a spec
 * sees each agent start and the task it carries. A failed train of one pull request names that one the culprit and sends
 * it back to its agent with the failed run (#1805, #1856). When a split train passes in one half and fails in the other,
 * the passing half is left to land and only the failing one is named. A held culprit is never tested again on the head
 * that failed, and rides again once main moves on (#1961, #1992).
 */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, test, vi } from 'vitest';
import { standInAgents } from '../../../stand-in-agents.ts';
import { branch, closedPulls, contains, env, fixture, git, listed, opened, pushed, pushTrain, type RunOn, repo, TRAIN_PR, trainRepo } from './train-harness.ts';

const at = `repos/${repo}`;

// Each pull request's branch on origin, so tf can make its agent's worktree on it.
const pushBranches = (cwd: string, heads: Map<number, string>) => {
  for (const [pull, head] of heads) {
    git(cwd, 'push', '-q', '--force', 'origin', `${head}:refs/heads/issue-${pull}`);
  }
};

// What tf's other machines and an agent's task read of each pull request: its own read, its head commit's date, and
// empty issue lists.
const pullFiles = (heads: Map<number, string>) => ({
  [`${at}/issues.json`]: [],
  [`${at}/issues/comments.json`]: [],
  [`${at}/actions/workflows/tests.yml/runs.json`]: { total_count: 0, workflow_runs: [] },
  ...Object.fromEntries(
    [...heads].flatMap(([number, sha]) => [
      [`${at}/commits/${sha}.json`, { sha, commit: { committer: { date: '2026-12-01T00:00:00Z' } } }],
      [`${at}/pulls/${number}.json`, { ...listed(number, `issue-${number}`, sha), mergeable: true, mergeable_state: 'clean' }],
    ]),
  ),
});

const SPEC = 'tests/specs/widget.test.ts';
const FAILING_TEST = `${SPEC} > It renders the widget`;
const FAILURE = 'AssertionError: expected 1 to be 2';

// A pane spec's failure: its assertion, then the captured screen, whose last rows show the cause (#3356).
const SCREEN = Array.from({ length: 30 }, (_, row) => `screen row ${row + 1}`);

// A failed run's one failed job, its log and its annotation, as GitHub lists them.
const failedJobFiles = (run: number, message: string[] = [FAILURE]) => {
  const job = run * 10;
  return {
    [`${at}/actions/runs/${run}/jobs.json`]: {
      total_count: 1,
      jobs: [
        {
          id: job,
          name: 'Train tests',
          status: 'completed',
          conclusion: 'failure',
          started_at: '2099-01-01T00:50:00Z',
          completed_at: '2099-01-01T01:00:00Z',
          steps: [
            { name: 'Set up job', status: 'completed', conclusion: 'success', number: 1 },
            { name: 'Run tests', status: 'completed', conclusion: 'failure', number: 2 },
          ],
        },
      ],
    },
    [`${at}/actions/jobs/${job}/logs.json`]: ['##[group]Run tests', `FAIL  ${FAILING_TEST}`, ...message, `❯ ${SPEC}:12:5`].join('\n'),
    [`${at}/check-runs/${job}/annotations.json`]: [{ message: 'Process completed with exit code 1.' }],
  };
};

const runUrl = (run: number) => `https://github.com/${repo}/actions/runs/${run}`;

// How many requests in the log match, as a count of ticks gone by.
const count = (log: string, match: (url: URL, method: string) => boolean) => requestLog(log).filter(({ url, method }) => match(new URL(url), method)).length;

// Resolves once tf has sent `more` further matching requests, so a spec knows the loop ticked on.
const ticked = async (log: string, match: (url: URL, method: string) => boolean, more = 4) => {
  const before = count(log, match);
  await vi.waitFor(
    () => {
      if (count(log, match) < before + more) {
        throw new Error(`tf sent ${count(log, match) - before} of ${more} more requests`);
      }
    },
    { timeout: 15_000, interval: 100 },
  );
};

const runsOn = (sha: string) => (url: URL) => url.pathname.endsWith('/actions/workflows/train-tests.yml/runs') && url.searchParams.get('head_sha') === sha;

const openList = (url: URL, method: string) => method === 'GET' && url.pathname === `/${at}/pulls`;

// Another train lands on main, pushed from a clone of the spec's own, so tf's checkout is left alone.
const landOnMain = (origin: string) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-culprit-main-'));
  git(dir, 'clone', '-q', origin, 'clone');
  const clone = path.join(dir, 'clone');
  writeFileSync(path.join(clone, 'landed.txt'), 'landed\n');
  git(clone, 'add', 'landed.txt');
  git(clone, 'commit', '-q', '-m', 'Another train landed');
  git(clone, 'push', '-q', 'origin', 'HEAD:main');
  return git(clone, 'rev-parse', 'HEAD');
};

/** The culprit of a failed train, from naming it to its agent's task and its ride on a later train (#2379). */
describe.skip('A failed train names its culprit and sends it back to its agent', () => {
  /**
   * A train with only #12 on it failed its tests. tf names #12 the culprit and starts its pull request's agent, whose task
   * carries the failed run: its URL, the head it failed at, and the failing test with its error, read from the run's
   * failed job. Without them the agent has nothing to fix, and the pull request rides the next train with the failure in
   * it (#1805, #2211).
   */
  test("It starts the culprit's agent with the failed train run, its failing test and that test's error", async () => {
    const { cwd, origin, main, heads } = trainRepo([12]);
    const train = pushTrain(cwd, main, heads);
    pushBranches(cwd, heads);
    const { log } = await proxyRequests();
    const dir = fixture(heads, { train, failed: '2099-01-01T01:00:00Z', files: { ...pullFiles(heads), ...failedJobFiles(7) } });
    const agents = standInAgents(cwd, { ...proxyEnv(dir, log), ...env, GH_TOKEN: 'gho_culprit_task' });

    await vi.waitFor(() => expect(agents.started.map(({ name }) => name)).toEqual(['pr #12']), { timeout: 20_000, interval: 200 });
    const [started] = agents.started;
    expect(started?.dir).toBe(`${cwd}/.worktrees/issue-12`);
    expect(started?.task).toContain(runUrl(7));
    expect(started?.task).toContain(train);
    expect(started?.task).toContain(FAILING_TEST);
    expect(started?.task).toContain(FAILURE);
    expect(await pushed(origin, 'culprit-12')).toBe(train);
  }, 60_000);

  /**
   * A pane spec's failure carries the captured screen, and the rows that show why it failed are often the last ones. The
   * culprit's agent gets the whole message, every row of it, so it can fix a flake at its root rather than guess (#3356).
   */
  test("It gives the culprit's agent the failing test's whole message, not just its first lines", async () => {
    const { cwd, main, heads } = trainRepo([12]);
    const train = pushTrain(cwd, main, heads);
    pushBranches(cwd, heads);
    const { log } = await proxyRequests();
    const dir = fixture(heads, { train, failed: '2099-01-01T01:00:00Z', files: { ...pullFiles(heads), ...failedJobFiles(7, [FAILURE, ...SCREEN]) } });
    const agents = standInAgents(cwd, { ...proxyEnv(dir, log), ...env, GH_TOKEN: 'gho_culprit_message' });

    await vi.waitFor(() => expect(agents.started.map(({ name }) => name)).toEqual(['pr #12']), { timeout: 20_000, interval: 200 });
    for (const row of SCREEN) {
      expect(agents.started[0]?.task).toContain(row);
    }
  }, 60_000);

  /**
   * Train #40 of #12 and #15 failed and was split into `split-40-a` and `split-40-b`, and the runs came back mixed:
   * #12's half passed and #15's failed, as when #15 broke something or a flaky spec hit only that run. The half that
   * passed is left to land on its own auto-merge: tf doesn't rebuild it, test it again or close it. #15, alone on the
   * failed half, is the culprit, and only its agent starts, with its own half's run (#1805, #1856).
   */
  test('It leaves a passing fix train to land and sends only the lone pull request of the failing one to its agent', async () => {
    const { cwd, origin, main, heads } = trainRepo([12, 15]);
    const [head12, head15] = [heads.get(12) ?? '', heads.get(15) ?? ''];
    const passing = pushTrain(cwd, main, new Map([[12, head12]]), 'split-40-a');
    const failing = pushTrain(cwd, main, new Map([[15, head15]]), 'split-40-b');
    pushBranches(cwd, heads);
    const { log } = await proxyRequests();
    const dir = fixture(heads, {
      fixTrains: [
        { number: 41, branch: 'split-40-a', sha: passing },
        { number: 42, branch: 'split-40-b', sha: failing },
      ],
      runs: {
        [passing]: { status: 'completed', conclusion: 'success', id: 8, branch: 'split-40-a' },
        [failing]: { status: 'completed', conclusion: 'failure', id: 9, branch: 'split-40-b' },
      },
      files: { ...pullFiles(heads), ...failedJobFiles(9) },
    });
    const agents = standInAgents(cwd, { ...proxyEnv(dir, log), ...env, GH_TOKEN: 'gho_culprit_flaky' });

    await vi.waitFor(() => expect(agents.started.map(({ name }) => name)).toEqual(['pr #15']), { timeout: 20_000, interval: 200 });
    expect(agents.started[0]?.task).toContain(runUrl(9));
    expect(agents.started[0]?.task).not.toContain(runUrl(8));

    await ticked(log, runsOn(passing));
    expect(agents.started.map(({ name }) => name)).toEqual(['pr #15']);
    expect(branch(origin, 'split-40-a')).toBe(passing);
    expect(branch(origin, 'split-40-b')).toBe(failing);
    expect(branch(origin, 'train')).toBe('');
    expect(opened(log)).toEqual([]);
    expect(closedPulls(log)).toEqual([]);
  }, 60_000);

  /**
   * #12 failed a train alone, so tf holds it on `culprit-12` at the head that failed (#2580). Its agent found only
   * flaky specs and pushed nothing. tf must not test that head again: no pull request opens for the hold and the branch
   * stays put, tick after tick (#1961). Once another train lands on main, the hold is released and #12 rides a new train built on
   * the newer main, tested there rather than at the head that failed (#1992).
   */
  test('It never tests a held culprit again on the head that failed, and lets it ride once main moves on', async () => {
    const { cwd, origin, main, heads } = trainRepo([12]);
    const head12 = heads.get(12) ?? '';
    const train = pushTrain(cwd, main, heads);
    pushBranches(cwd, heads);
    const { log } = await proxyRequests();
    const failedRun: Record<string, RunOn> = { [train]: { status: 'completed', conclusion: 'failure', id: 7 } };
    const files = { ...pullFiles(heads), ...failedJobFiles(7) };
    const agents = standInAgents(cwd, {
      ...proxyEnv(fixture(heads, { train, failed: '2099-01-01T01:00:00Z', files }), log),
      ...env,
      GH_TOKEN: 'gho_culprit_held',
    });

    expect(await pushed(origin, 'culprit-12')).toBe(train);
    // With #12 held, the failed train has nothing left on it, so tf closes its pull request.
    await vi.waitFor(() => expect(closedPulls(log)).toContain(TRAIN_PR), { timeout: 15_000, interval: 100 });
    // The start runs `tf prompt` in its own process, which can outlast the ticks below on a loaded runner (#2640).
    await vi.waitFor(() => expect(agents.started.map(({ name }) => name)).toEqual(['pr #12']), { timeout: 20_000, interval: 200 });
    proxyEnv(fixture(heads, { runs: failedRun, files }), log);
    await ticked(log, openList, 6);
    expect(branch(origin, 'culprit-12')).toBe(train);
    expect(opened(log)).toEqual([]);
    expect(contains(origin, head12, branch(origin, 'train'))).toBe(false);
    // The stand-in starts an agent only once `tf prompt` returns, which can lag the loop's ticks on a loaded runner.
    await vi.waitFor(() => expect(agents.started.map(({ name }) => name)).toEqual(['pr #12']), { timeout: 15_000, interval: 100 });

    const landed = landOnMain(origin);
    await vi.waitFor(() => expect(branch(origin, 'culprit-12')).toBe(''), { timeout: 15_000, interval: 100 });
    await pushed(origin, 'train', head => contains(origin, landed, head) && contains(origin, head12, head));
    await vi.waitFor(() => expect(opened(log)).toContainEqual(expect.objectContaining({ head: 'train', base: 'main' })), { timeout: 15_000 });
    expect(opened(log).map(({ head }) => head)).not.toContain('culprit-12');
  }, 60_000);
});
