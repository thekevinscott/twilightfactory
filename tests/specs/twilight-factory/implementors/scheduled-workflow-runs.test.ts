/**
 * The tests-flaky agent reads the runs of flaky.yml, not tests.yml, so agent.json names the workflow (#1682).
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { scheduledAgents, scheduledStep } from '../../../../packages/twilight-factory/src/scheduled-agents.ts';
import { checkout, fakeGitHub, repo } from './fakes.ts';

const NOW = Date.parse('2026-12-07T04:00:00Z');
const FLAKY = { name: 'tests-flaky', cron: '0 6 * * *', label: 'flaky', runs: 1, workflow: 'flaky.yml' };
const RUN = {
  id: 9,
  status: 'completed',
  conclusion: 'failure',
  created_at: '2026-12-07T01:00:00Z',
  head_sha: 'abc',
  display_title: 'Flaky (10)',
  html_url: 'https://github.com/owner/name/actions/runs/9',
};

/** With `workflow` set, tf reads that workflow's runs instead of tests.yml's. */
test("A new run of an agent that names a workflow gets that workflow's runs", async () => {
  const { cwd } = checkout();
  const github = fakeGitHub(({ url }) => {
    const { pathname } = new URL(url);
    if (pathname === '/repos/owner/name/actions/workflows/flaky.yml/runs') {
      return { total_count: 1, workflow_runs: [RUN] };
    }
    if (pathname === '/repos/owner/name/actions/workflows/tests.yml/runs') {
      return { total_count: 0, workflow_runs: [] };
    }
    if (pathname === '/repos/owner/name/actions/runs/9/jobs') {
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
  expect(runs).toMatchObject([{ id: 9, displayTitle: 'Flaky (10)' }]);
});

/** The `workflow` field in agent.json must reach the scheduler, or the agent silently reads tests.yml. */
test('It reads workflow from agent.json', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'tf-agents-'));
  mkdirSync(path.join(root, 'agents', 'tests-flaky'), { recursive: true });
  writeFileSync(path.join(root, 'agents', 'tests-flaky', 'agent.json'), JSON.stringify(FLAKY));
  expect(await scheduledAgents(root)).toEqual([FLAKY]);
});
