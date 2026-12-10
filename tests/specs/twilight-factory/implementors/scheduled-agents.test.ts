/**
 * tf's loop runs the scheduled machine for each agent in agents/<name>/ and starts its runs through the agent machine (#1125, packages/state-machines/scheduled/README.md). Each spec steps one agent, qa, on a real git checkout with a fake GitHub.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { journalRequests, requestAgent } from '../../../../packages/twilight-factory/src/agent-requests.ts';
import { mainFailing, requestScheduledRun, scheduledAgents, scheduledStep } from '../../../../packages/twilight-factory/src/scheduled-agents.ts';
import { checkout, fakeGitHub, git, repo } from './fakes.ts';

const ROOT = path.resolve(import.meta.dirname, '../../../..');
const STATE_FILE = '.state/scheduled/agent.json';
const NOW = Date.parse('2026-12-07T04:00:00Z');
const DUE = '2026-12-07T03:00:00.000Z';
const QA = { name: 'qa', cron: '0 3 * * *', label: 'qa' };

const answering = (pulls: unknown[] = []) =>
  fakeGitHub(({ url, body }) => {
    if (url.endsWith('/graphql')) {
      const query = String(body?.query);
      if (query.includes('RepositoryId')) {
        return { data: { repository: { id: 'R_1' } } };
      }
      if (query.includes('PullRequestCreate')) {
        return { data: { createPullRequest: { pullRequest: { url: 'https://github.com/owner/name/pull/40' } } } };
      }
      return { data: {} };
    }
    const { pathname } = new URL(url);
    if (pathname === '/repos/owner/name/pulls') {
      return pulls;
    }
    if (pathname === '/repos/owner/name/pulls/40') {
      return { node_id: 'PR_40', draft: false };
    }
    if (pathname === '/repos/owner/name/issues') {
      return [];
    }
    return {};
  });

const setup = (failing = false) => {
  const { cwd, origin } = checkout();
  const pulls: unknown[] = [];
  const github = answering(pulls);
  const launched: { name: string; dir: string; stateFile: string }[] = [];
  const context = {
    github: github.github,
    repo,
    cwd,
    // #1468: the run's pull requests come from gh's issue-to-PR map, here the test's own list.
    pullRequests: {
      branch: async (branch: string) =>
        (pulls as { number: number; state: string; merged_at: string | null; head: { ref: string; sha: string } }[])
          .filter(({ head }) => head.ref === branch)
          .map(pr => ({
            number: pr.number,
            branch: pr.head.ref,
            headSha: pr.head.sha,
            merged: pr.merged_at !== null,
            draft: false,
            url: '',
            closed: pr.state === 'closed',
          })),
      refresh: () => undefined,
    },
    launch: (name: string) => async (worktree: string, file: string) => {
      launched.push({ name, dir: worktree, stateFile: file });
    },
    // #1625: whether main's tests are failing.
    failing: async () => failing,
  };
  const dir = path.join(cwd, '.worktrees', 'agent-qa');
  const stateFile = path.join(dir, STATE_FILE);
  const readState = () => JSON.parse(readFileSync(stateFile, 'utf8'));
  const withState = (state: object) => writeFileSync(stateFile, JSON.stringify(state));
  const step = (now = NOW) => scheduledStep(context, QA, now);
  return { cwd, origin, dir, stateFile, github, pulls, launched, readState, withState, step, context };
};

const posted = (requests: ReturnType<typeof fakeGitHub>['requests']) =>
  requests.filter(({ method }) => method === 'POST').map(({ url, body }) => ({ path: new URL(url).pathname, body }));

/** Reads this repo's own agents/ folder, so a real agent dropping off the schedule fails here. */
test('It schedules every agent in agents/', async () => {
  const names = (await scheduledAgents(ROOT)).map(({ name }) => name);
  expect(names).toContain('qa');
});

/** `disabled` lets an agent stay in the repo without running. It must not reach the schedule at all. */
test('It skips an agent whose agent.json marks it disabled', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-agents-'));
  const configs = { on: { cron: '0 3 * * *', label: 'on' }, off: { cron: '0 3 * * *', label: 'off', disabled: true } };
  for (const [name, config] of Object.entries(configs)) {
    mkdirSync(path.join(dir, 'agents', name), { recursive: true });
    writeFileSync(path.join(dir, 'agents', name, 'agent.json'), JSON.stringify({ name, ...config }));
  }
  expect(await scheduledAgents(dir)).toEqual([{ name: 'on', cron: '0 3 * * *', label: 'on' }]);
});

/** Each run gets its own worktree and branch, and the state file records which cron fire it answers, so that fire isn't run twice. */
test('A new agent starts a run: its worktree on agent-<name> from main, with the fire it answers', async () => {
  const { dir, readState, step } = setup();
  expect(await step()).toBe('NEW_RUN');
  expect(git(dir, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('agent-qa');
  expect(readState()).toEqual({ state: 'not-started', tries: 0, due: DUE });
});

/** A scheduled run uses the same agent machine as issues and PRs, so restarts and delivery work the same way. */
test('The next tick starts the agent through the agent machine', async () => {
  const { dir, stateFile, launched, step } = setup();
  await step();
  expect(await step()).toBe('AGENT');
  expect(launched).toEqual([{ name: 'qa', dir, stateFile }]);
});

/** A scheduled agent has no issue to comment on. Its findings become issues under its label, and a comment.md is ignored. */
test('A finished run files the issues it reported under its label, and posts no comment', async () => {
  const { dir, github, readState, withState, step } = setup();
  await step();
  withState({ ...readState(), state: 'complete', tries: 1 });
  mkdirSync(path.join(dir, '.state/issues'), { recursive: true });
  writeFileSync(path.join(dir, '.state/issues/stale.md'), '# Help text is stale\n\nIt names a gone command.\n');
  writeFileSync(path.join(dir, '.state/scheduled/comment.md'), 'Not for posting.');
  expect(await step()).toBe('AGENT');
  const filed = posted(github.requests);
  expect(filed).toHaveLength(1);
  expect(filed[0]).toMatchObject({ path: '/repos/owner/name/issues', body: { title: 'Help text is stale', labels: ['qa'] } });
  expect(existsSync(path.join(dir, '.state/issues/stale.md'))).toBe(false);
});

/** Once it has filed everything, the run rests until the cron fires again. */
test('A finished run with nothing left to file waits for the next fire', async () => {
  const { github, readState, withState, step } = setup();
  await step();
  withState({ ...readState(), state: 'complete', tries: 1 });
  expect(await step()).toBe('WAIT');
  expect(posted(github.requests)).toEqual([]);
});

/** A run's code changes go through a PR from `agent-<name>` like any agent's work. */
test('A finished run with commits opens a pull request from agent-<name>, with auto-merge on', async () => {
  const { dir, origin, github, readState, withState, step } = setup();
  await step();
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'Fix the README', '-m', 'A command it named is gone.');
  withState({ ...readState(), state: 'complete', tries: 1 });
  expect(await step()).toBe('AGENT');
  expect(git(origin, 'log', '-1', '--format=%s', 'agent-qa')).toBe('Fix the README');
  const created = github.requests.find(({ body }) => String(body?.query).includes('PullRequestCreate'));
  expect(created?.body?.variables).toMatchObject({ input: { headRefName: 'agent-qa', baseRefName: 'main' } });
  expect(github.requests.some(({ body }) => String(body?.query).includes('EnableAutoMerge'))).toBe(true);
});

const report = (dir: string) => {
  mkdirSync(path.join(dir, '.state/issues'), { recursive: true });
  writeFileSync(path.join(dir, '.state/issues/stale.md'), '# Help text is stale\n\nIt names a gone command.\n');
};

const filedIssues = (requests: ReturnType<typeof fakeGitHub>['requests']) => posted(requests).filter(({ path: url }) => url === '/repos/owner/name/issues');

/** Commits and reports are separate outputs. Neither waits on the other, so one step does both. */
test('A finished run with commits and reports opens its pull request and files its issues on the same step', async () => {
  const { dir, github, readState, withState, step } = setup();
  await step();
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'Fix the README');
  report(dir);
  withState({ ...readState(), state: 'complete', tries: 1 });
  expect(await step()).toBe('AGENT');
  expect(github.requests.some(({ body }) => String(body?.query).includes('PullRequestCreate'))).toBe(true);
  const filed = filedIssues(github.requests);
  expect(filed).toHaveLength(1);
  expect(filed[0]).toMatchObject({ body: { title: 'Help text is stale', labels: ['qa'] } });
  expect(existsSync(path.join(dir, '.state/issues/stale.md'))).toBe(false);
});

/** A rejected PR must not lose the run's reports or block the schedule. The next fire starts fresh. */
test('A finished run whose pull request closed unmerged still files its reports, and the next fire starts a new run', async () => {
  const { dir, github, pulls, readState, withState, step } = setup();
  await step(Date.parse('2026-12-05T04:00:00Z'));
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'Fix the README');
  git(dir, 'push', '-q', 'origin', 'HEAD:refs/heads/agent-qa');
  git(dir, 'fetch', '-q', 'origin', 'agent-qa:refs/remotes/origin/agent-qa');
  pulls.push({ number: 40, state: 'closed', merged_at: null, head: { ref: 'agent-qa', sha: git(dir, 'rev-parse', 'HEAD') } });
  report(dir);
  withState({ ...readState(), state: 'complete', tries: 1 });
  expect(await step(Date.parse('2026-12-05T05:00:00Z'))).toBe('AGENT');
  const filed = filedIssues(github.requests);
  expect(filed).toHaveLength(1);
  expect(filed[0]).toMatchObject({ body: { title: 'Help text is stale', labels: ['qa'] } });
  expect(existsSync(path.join(dir, '.state/issues/stale.md'))).toBe(false);
  expect(await step()).toBe('NEW_RUN');
});

/** A new fire moves the worktree to the latest main, so each run sees current code and not the last run's base. */
test('A fire since the last run starts a new run from the latest main', async () => {
  const { cwd, dir, readState, withState, step } = setup();
  await step(Date.parse('2026-12-05T04:00:00Z'));
  withState({ ...readState(), state: 'complete', tries: 1 });
  git(cwd, 'commit', '-q', '--allow-empty', '-m', 'later');
  git(cwd, 'push', '-q', 'origin', 'main');
  expect(await step()).toBe('NEW_RUN');
  expect(git(dir, 'rev-parse', 'HEAD')).toBe(git(cwd, 'rev-parse', 'main'));
  expect(readState()).toEqual({ state: 'not-started', tries: 0, due: DUE });
});

/** Starting a new run would reset the branch under the open PR. The next run waits until that PR closes. */
test('An open pull request from the last run holds the next run back', async () => {
  const { dir, pulls, readState, withState, step } = setup();
  await step(Date.parse('2026-12-05T04:00:00Z'));
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'Fix the README');
  pulls.push({ number: 40, state: 'open', merged_at: null, head: { ref: 'agent-qa', sha: git(dir, 'rev-parse', 'HEAD') } });
  withState({ ...readState(), state: 'complete', tries: 1 });
  expect(await step()).not.toBe('NEW_RUN');
  expect(git(dir, 'log', '-1', '--format=%s')).toBe('Fix the README');
});

/** Each run starts from main, so its push must replace the last run's `agent-<name>`, not build on it (#1539). */
test("A new run's delivery replaces the last run's agent-<name> branch with only its own commits", async () => {
  const { cwd, dir, origin, pulls, readState, withState, step } = setup();
  await step(Date.parse('2026-12-05T04:00:00Z'));
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'First run');
  withState({ ...readState(), state: 'complete', tries: 1 });
  expect(await step(Date.parse('2026-12-05T05:00:00Z'))).toBe('AGENT');
  expect(git(origin, 'log', '-1', '--format=%s', 'agent-qa')).toBe('First run');
  pulls.push({ number: 40, state: 'closed', merged_at: '2026-12-05T06:00:00Z', head: { ref: 'agent-qa', sha: git(dir, 'rev-parse', 'HEAD') } });
  git(cwd, 'commit', '-q', '--allow-empty', '-m', 'later');
  git(cwd, 'push', '-q', 'origin', 'main');
  expect(await step()).toBe('NEW_RUN');
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'Second run');
  withState({ ...readState(), state: 'complete', tries: 1 });
  expect(await step()).toBe('AGENT');
  expect(git(origin, 'log', '--format=%s', 'main..agent-qa')).toBe('Second run');
});

/** The subagent is named after the agent, not an issue or PR number, so the mod can find and track it. */
test('A scheduled run asks the mod for a subagent named by its agent', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-request-'));
  const stateFile = path.join(dir, STATE_FILE);
  const lines: string[] = [];
  await requestAgent(
    journalRequests(line => {
      lines.push(line);
    }),
    { kind: 'agent', name: 'qa' },
    50,
  )(dir, stateFile, undefined);
  expect(JSON.parse(lines[0]?.slice('agent: start '.length) ?? '')).toEqual({ kind: 'agent', name: 'qa', dir, stateFile });
});

/** By default a scheduled agent doesn't run while main is failing, and its fire waits until main passes (#1625). An agent can opt in with `runWhileFailing`. */
test('A fire while main is failing waits, unless the agent runs while main is failing', async () => {
  const waiting = setup(true);
  expect(await waiting.step()).toBe('WAIT');
  expect(existsSync(waiting.stateFile)).toBe(false);
  const running = setup(true);
  expect(await scheduledStep(running.context, { ...QA, runWhileFailing: true }, NOW)).toBe('NEW_RUN');
  expect(running.readState()).toEqual({ state: 'not-started', tries: 0, due: DUE });
});

/** tf files no red issue since #1809, so main counts as failing when its last completed tests run failed (#1935). */
test("A fire waits when main's last tests run failed and no red issue is open", async () => {
  const { context, stateFile } = setup();
  const inputs: Record<string, unknown> = { 'main.completed_run': { id: 7, status: 'completed', conclusion: 'failure' }, 'main.red_issues': [] };
  const first = (async (type: string) => inputs[type]) as Parameters<typeof mainFailing>[0];
  expect(await scheduledStep({ ...context, failing: () => mainFailing(first) }, QA, NOW)).toBe('WAIT');
  expect(existsSync(stateFile)).toBe(false);
});

/** Under trains tf runs no tests on main (#1924), so its last run is stale and main counts as passing (#1956). */
test("Under trains, a fire runs even when main's last tests run failed", async () => {
  const { context } = setup();
  const inputs: Record<string, unknown> = { 'main.completed_run': { id: 7, status: 'completed', conclusion: 'failure' } };
  const first = (async (type: string) => inputs[type]) as Parameters<typeof mainFailing>[0];
  expect(await scheduledStep({ ...context, failing: () => mainFailing(first, true) }, QA, NOW)).toBe('NEW_RUN');
});

/**
 * Kevin turns scheduled agents on one at a time to watch each (#2347). An agent with `"active": false` in its agent.json
 * sits out its due fires; once it is active again, its next due fire starts a run.
 */
test('An inactive agent whose cron is due does not start, and flipping it to active starts it on the next due fire', async () => {
  const { stateFile, readState, withState, step, context } = setup();
  await step(Date.parse('2026-12-05T04:00:00Z'));
  withState({ ...readState(), state: 'complete', tries: 1 });
  expect(await scheduledStep(context, { ...QA, active: false }, NOW)).toBe('WAIT');
  expect(readState()).toEqual({ state: 'complete', tries: 1, due: '2026-12-05T03:00:00.000Z' });
  const never = setup();
  expect(await scheduledStep(never.context, { ...QA, active: false }, NOW)).toBe('WAIT');
  expect(existsSync(never.stateFile)).toBe(false);
  expect(await scheduledStep(context, QA, NOW)).toBe('NEW_RUN');
  expect(JSON.parse(readFileSync(stateFile, 'utf8'))).toEqual({ state: 'not-started', tries: 0, due: DUE });
});

/**
 * `tf run-agent` still runs an inactive agent once, so Kevin can watch one run without turning its cron on (#2347). An
 * agent that never ran gets its worktree and a state file with no `due`, which counts as asked for.
 */
test('Run now starts one run of an inactive agent, even one that never ran, and its cron stays off', async () => {
  const { cwd, readState, withState, context } = setup();
  mkdirSync(path.join(cwd, 'agents', 'qa'), { recursive: true });
  writeFileSync(path.join(cwd, 'agents', 'qa', 'agent.json'), JSON.stringify({ ...QA, active: false }));
  expect(await requestScheduledRun(cwd, 'qa')).toEqual({ queued: true, message: "qa runs on tf's next tick" });
  expect(await scheduledStep(context, { ...QA, active: false }, NOW)).toBe('NEW_RUN');
  withState({ ...readState(), state: 'complete', tries: 1 });
  expect(await scheduledStep(context, { ...QA, active: false }, Date.parse('2026-12-08T04:00:00Z'))).toBe('WAIT');
});
