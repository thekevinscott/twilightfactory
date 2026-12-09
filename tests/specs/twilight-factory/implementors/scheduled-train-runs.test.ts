/**
 * Under trains nothing runs on main (#1924), so the tests-flaky agent found no runs and did nothing (#2087). An agent
 * whose agent.json sets `trains` gets the finished "Train tests" runs of `train` and `train-fix-*` instead, each with
 * its branch, so it can find a spec that failed on a train and passed once the culprit's pull request rode alone.
 */
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { scheduledAgents, scheduledStep } from '../../../../packages/twilight-factory/src/scheduled-agents.ts';
import { checkout, fakeGitHub, repo } from './fakes.ts';

const NOW = Date.parse('2026-12-09T06:00:00Z');
const FLAKY = { name: 'tests-flaky', cron: '0 6 * * *', label: 'flaky', runs: 2, trains: true as const };

const run = (id: number, branch: string, status: string, conclusion: string | null) => ({
  id,
  status,
  conclusion,
  created_at: `2026-12-09T0${id}:00:00Z`,
  head_sha: `sha${id}`,
  head_branch: branch,
  display_title: 'Train tests',
  html_url: `https://github.com/owner/name/actions/runs/${id}`,
});

/** Newest first: a train still testing, a feeder whose jobs skip, a failed train, a passing fix train and one more failed train. */
const RUNS = [
  run(5, 'train', 'in_progress', null),
  run(4, 'issue-12', 'completed', 'skipped'),
  run(3, 'train', 'completed', 'failure'),
  run(2, 'train-fix-3', 'completed', 'success'),
  run(1, 'train', 'completed', 'failure'),
];

/** tf lists train-tests.yml's runs across branches and keeps the finished ones from train and train-fix-*, up to `runs`. */
test('A new run of an agent that asks for train runs gets the last finished Train tests runs of train and its fix trains', async () => {
  const { cwd } = checkout();
  const github = fakeGitHub(({ url }) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname === '/repos/owner/name/actions/workflows/train-tests.yml/runs') {
      const listed = searchParams.has('branch') ? [] : RUNS;
      return { total_count: listed.length, workflow_runs: listed };
    }
    if (pathname.endsWith('/runs') && pathname.includes('/workflows/')) {
      return { total_count: 0, workflow_runs: [] };
    }
    if (/^\/repos\/owner\/name\/actions\/runs\/\d+\/jobs$/.test(pathname)) {
      return { total_count: 0, jobs: [] };
    }
    if (pathname === '/repos/owner/name/pulls') {
      return [];
    }
    return {};
  });
  const context = {
    github: github.github,
    repo,
    cwd,
    pullRequests: { branch: async () => [], refresh: () => undefined },
    launch: () => () => Promise.resolve(),
    failing: async () => false,
  };
  expect(await scheduledStep(context, FLAKY, NOW)).toBe('NEW_RUN');
  const runs = JSON.parse(readFileSync(path.join(cwd, '.worktrees', 'agent-tests-flaky', '.state/runs/runs.json'), 'utf8'));
  expect(runs).toMatchObject([
    { id: 3, conclusion: 'failure', headSha: 'sha3', headBranch: 'train' },
    { id: 2, conclusion: 'success', headSha: 'sha2', headBranch: 'train-fix-3' },
  ]);
  expect(runs).toHaveLength(2);
});

/** The repo's own tests-flaky agent asks for train runs, so it no longer waits on runs main never gets. */
test("The tests-flaky agent's agent.json asks for train runs", async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'tf-agents-'));
  mkdirSync(path.join(root, 'agents', 'tests-flaky'), { recursive: true });
  copyFileSync(path.join(import.meta.dirname, '../../../../agents/tests-flaky/agent.json'), path.join(root, 'agents', 'tests-flaky', 'agent.json'));
  const [agent] = await scheduledAgents(root);
  expect(agent).toMatchObject({ name: 'tests-flaky', trains: true });
  expect(agent?.runs).toBeGreaterThan(1);
});
