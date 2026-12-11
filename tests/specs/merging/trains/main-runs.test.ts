/**
 * Tests on main under trains (#2463). Kevin wants every commit on main checked, or being checked, even though only a
 * green train moves main. That reverses #1924, which ran nothing on main under trains. These specs watch only the
 * dispatches tf sends GitHub (#2367).
 */
import { test } from 'curtaincall/vitest';
import { describe, expect, vi } from 'vitest';
import { env, fixture, repo, trainRepo } from './train-harness.ts';

const isDispatch = ({ method, url }: { method: string; url: string }) => method === 'POST' && url.endsWith('/actions/workflows/tests.yml/dispatches');
const isPulls = ({ url }: { url: string }) => url.includes('/pulls?state=open');

const dispatched = (log: string) => requestLog(log).filter(isDispatch);

// Resolves once tf has listed the open pull requests a few more times, one listing per tick.
const ticked = async (log: string, more = 3) => {
  const from = requestLog(log).filter(isPulls).length;
  await vi.waitFor(
    () => {
      if (requestLog(log).filter(isPulls).length < from + more) {
        throw new Error(`tf has not ticked ${more} more times`);
      }
    },
    { timeout: 15_000, interval: 100 },
  );
};

// GitHub's answers for main: its head is `bbb`, and the last tests.yml run on main is `run`, on `aaa`.
const mainFiles = (status: 'in_progress' | 'completed') => {
  const at = `repos/${repo}`;
  return {
    [`${at}/actions/workflows/tests.yml.json`]: { id: 1, name: 'Tests', path: '.github/workflows/tests.yml', state: 'active' },
    [`${at}/actions/workflows/tests.yml/runs.json`]: {
      total_count: 1,
      workflow_runs: [
        {
          id: 9,
          status,
          conclusion: status === 'completed' ? 'success' : null,
          created_at: '2099-01-01T00:00:00Z',
          run_started_at: '2099-01-01T00:00:00Z',
          head_sha: 'aaa',
          head_branch: 'main',
          display_title: 'Tests (plain)',
          html_url: `https://github.com/${repo}/actions/runs/9`,
        },
      ],
    },
    [`${at}/actions/workflows/tests.yml/dispatches.204.json`]: '',
    [`${at}/commits/HEAD.json`]: { sha: 'bbb' },
    [`${at}/commits/main.json`]: { sha: 'bbb' },
    [`${at}/commits/bbb/statuses.json`]: [],
    [`${at}/statuses/bbb.201.json`]: { context: 'tf/tests', state: 'pending' },
  };
};

/** How tf tests main under `merge = "train"`: one run at a time, with main's newest head next (#2463). */
describe('Tests on main under trains', () => {
  /**
   * Main moved to `bbb` while a run on `aaa` was in progress. tf starts no second run beside it. Once that run ends,
   * tf dispatches one run on main, which tests its newest head, so every commit on main is checked or being checked.
   */
  test("It runs main's tests one at a time under trains, and tests main's newest head once the run in flight ends", async ({ terminal }) => {
    const { cwd, heads } = trainRepo([]);
    const requests = await proxyRequests();
    await startTf(terminal, { fixture: fixture(heads, { files: mainFiles('in_progress') }), log: requests.log, cwd, env });

    await ticked(requests.log);
    expect(dispatched(requests.log)).toEqual([]);

    proxyEnv(fixture(heads, { files: mainFiles('completed') }), requests.log);
    await vi.waitFor(
      () => expect(dispatched(requests.log).map(({ body }) => JSON.parse(body as string))).toContainEqual(expect.objectContaining({ ref: 'main' })),
      {
        timeout: 15_000,
      },
    );
  }, 45_000);
});
