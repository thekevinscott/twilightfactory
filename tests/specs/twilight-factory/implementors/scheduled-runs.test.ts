/**
 * Agents get GitHub data from tf, never the gh CLI (#1395). An agent whose agent.json asks for `runs` finds main's last tests runs, their jobs and the jobs' logs in its worktree when its run starts.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as gh from 'twilight-gh';
import { expect, test } from 'vitest';
import { SCHEDULED_STATE_FILE, scheduledAgents, scheduledStep } from '../../../../packages/twilight-factory/src/scheduled-agents.ts';
import { checkout, fakeGitHub, repo } from './fakes.ts';

const NOW = Date.parse('2026-12-07T04:00:00Z');
const SPEED = { name: 'tests-speed', cron: '0 4 * * *', label: 'speed', runs: 2 };

const RUN = {
  id: 7,
  status: 'completed',
  conclusion: 'success',
  created_at: '2026-12-07T01:00:00Z',
  head_sha: 'abc',
  display_title: 'Tests (plain)',
  html_url: 'https://github.com/owner/name/actions/runs/7',
  run_started_at: '2026-12-07T01:00:00Z',
  updated_at: '2026-12-07T01:10:00Z',
};
const JOB = { id: 70, name: 'budget', status: 'completed', conclusion: 'success', started_at: '2026-12-07T01:00:00Z', completed_at: '2026-12-07T01:05:00Z' };

const setup = (agent: { name: string; cron: string; label: string; runs?: number }, workflowRuns: unknown[] = [RUN]) => {
  const { cwd } = checkout();
  const github = fakeGitHub(({ url }) => {
    const { pathname } = new URL(url);
    if (pathname === '/repos/owner/name/actions/workflows/tests.yml/runs') {
      return { total_count: workflowRuns.length, workflow_runs: workflowRuns };
    }
    if (pathname === '/repos/owner/name/actions/runs/7/jobs') {
      return { total_count: 1, jobs: [JOB] };
    }
    if (pathname === '/repos/owner/name/actions/jobs/70/logs') {
      return 'tf start-up in ms: first status 300, ready 450';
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
  const dir = path.join(cwd, '.worktrees', `agent-${agent.name}`);
  return { dir, github, step: () => scheduledStep(context, agent, NOW) };
};

/** tf writes runs.json, a jobs.json per run and a log per job under .state/runs/, so the speed agent can read timings without touching GitHub. */
test("A new run of an agent that asks for runs gets main's last tests runs, their jobs and the job logs", async () => {
  const { dir, step } = setup(SPEED);
  expect(await step()).toBe('NEW_RUN');
  const runs = JSON.parse(readFileSync(path.join(dir, '.state/runs/runs.json'), 'utf8'));
  expect(runs).toMatchObject([{ id: 7, conclusion: 'success', headSha: 'abc' }]);
  const jobs = JSON.parse(readFileSync(path.join(dir, '.state/runs/7/jobs.json'), 'utf8'));
  expect(jobs).toMatchObject([{ id: 70, name: 'budget', startedAt: JOB.started_at, completedAt: JOB.completed_at }]);
  expect(readFileSync(path.join(dir, '.state/runs/7/70.log'), 'utf8')).toContain('tf start-up in ms:');
});

/** With no runs on main, runs.json is an empty list and the run still starts (#1564). An empty history is not an error. */
test('A new run of an agent that asks for runs starts when main has none', async () => {
  const { dir, step } = setup(SPEED, []);
  expect(await step()).toBe('NEW_RUN');
  expect(JSON.parse(readFileSync(path.join(dir, '.state/runs/runs.json'), 'utf8'))).toEqual([]);
  expect(JSON.parse(readFileSync(path.join(dir, '.state/scheduled/agent.json'), 'utf8'))).toMatchObject({ state: 'not-started' });
});

/** A failed read must not leave a half-started run behind. No state file is written, so the next tick tries the whole step again. */
test('A new run whose runs read fails leaves the state file as it was and is tried again on the next tick', async () => {
  const { cwd } = checkout();
  let failing = true;
  const fetch = async (url: string) => {
    const { pathname } = new URL(url);
    if (pathname === '/repos/owner/name/actions/workflows/tests.yml/runs') {
      return failing ? Response.json({ message: 'Server Error' }, { status: 500 }) : Response.json({ total_count: 1, workflow_runs: [RUN] });
    }
    if (pathname === '/repos/owner/name/actions/runs/7/jobs') {
      return Response.json({ total_count: 1, jobs: [JOB] });
    }
    return Response.json(pathname === '/repos/owner/name/pulls' ? [] : {});
  };
  const github = gh.client('token', { request: { fetch } }, { paced: false });
  const context = {
    github,
    repo,
    cwd,
    pullRequests: { branch: async () => [], refresh: () => undefined },
    launch: () => () => Promise.resolve(),
    failing: async () => false,
  };
  const stateFile = path.join(cwd, '.worktrees', `agent-${SPEED.name}`, SCHEDULED_STATE_FILE);
  await expect(scheduledStep(context, SPEED, NOW)).rejects.toThrow();
  expect(existsSync(stateFile)).toBe(false);
  failing = false;
  expect(await scheduledStep(context, SPEED, NOW)).toBe('NEW_RUN');
});

/** Only agents that ask for runs pay for the Actions reads, which share tf's rate limit. */
test('A new run of an agent that asks for no runs reads none', async () => {
  const { dir, github, step } = setup({ name: 'qa', cron: '0 3 * * *', label: 'qa' });
  expect(await step()).toBe('NEW_RUN');
  expect(existsSync(path.join(dir, '.state/runs'))).toBe(false);
  expect(github.requests.some(({ url }) => url.includes('/actions/'))).toBe(false);
});

/** The `runs` count in agent.json must reach the scheduler, or the agent gets no runs. */
test('It reads runs from agent.json', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'tf-agents-'));
  mkdirSync(path.join(root, 'agents', 'tests-speed'), { recursive: true });
  writeFileSync(path.join(root, 'agents', 'tests-speed', 'agent.json'), JSON.stringify(SPEED));
  expect(await scheduledAgents(root)).toEqual([SPEED]);
});

/** Reads the repo's real tests-speed config, so dropping `runs` from it fails here and not in a silent empty run. */
test('The tests-speed agent asks for runs', async () => {
  const config = JSON.parse(readFileSync(path.resolve(import.meta.dirname, '../../../../agents/tests-speed/agent.json'), 'utf8'));
  expect(config.runs).toBeGreaterThan(0);
});
