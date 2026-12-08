import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { askedKevin } from '../../../../packages/twilight-factory/src/agent-owner.ts';
import { agentImplementor } from '../../../../packages/twilight-factory/src/implementors/agent.ts';
import { issueAgent, issueImplementor } from '../../../../packages/twilight-factory/src/implementors/issue.ts';
import { commitChange, changeMachine, checkout, fakeGitHub, git, repo } from './fakes.ts';

// #779: tf acts on each state of the issue machine (packages/state-machines/issue/README.md).

const setup = () => {
  const { cwd, origin } = checkout();
  const github = fakeGitHub();
  let entered = 0;
  let stops = 0;
  const actions = issueImplementor({ github: github.github, repo, cwd, issue: 12, agent: async () => { entered += 1; }, stopAgent: () => { stops += 1; } });
  const dir = path.join(cwd, '.worktrees', 'issue-12');
  return { cwd, origin, dir, github, actions, entered: () => entered, stops: () => stops };
};

test('It has an action for every state of the issue machine', () => {
  expect(Object.keys(setup().actions).toSorted()).toEqual(['AGENT', 'CLEANUP', 'CLOSE', 'STOP_AGENT', 'WAIT']);
});

test('CLOSE closes the epic', async () => {
  const { github, actions } = setup();
  await actions.CLOSE();
  expect(github.requests.map(({ method, url }) => `${method} ${new URL(url).pathname}`)).toEqual(['PATCH /repos/owner/name/issues/12']);
  expect(github.requests[0]?.body).toMatchObject({ state: 'closed' });
});

test("STOP_AGENT asks the mod to stop the issue's agent and sets its state to stopped", async () => {
  const { cwd, dir, actions, stops } = setup();
  git(cwd, 'worktree', 'add', '-q', dir, '-b', 'issue-12');
  const stateFile = path.join(dir, '.state/agent/agent.json');
  mkdirSync(path.dirname(stateFile), { recursive: true });
  writeFileSync(stateFile, JSON.stringify({ state: 'working', tries: 1, pid: 1 }));
  await actions.STOP_AGENT();
  expect(stops()).toBe(1);
  expect(JSON.parse(readFileSync(stateFile, 'utf8'))).toMatchObject({ state: 'stopped', tries: 1 });
});

test('CLEANUP removes the worktree and its branch', async () => {
  const { cwd, dir, actions } = setup();
  git(cwd, 'worktree', 'add', '-q', dir, '-b', 'issue-12');
  await actions.CLEANUP();
  expect(existsSync(dir)).toBe(false);
  expect(git(cwd, 'branch', '--list', 'issue-12')).toBe('');
});

test('AGENT enters the agent machine', async () => {
  const { github, actions, entered } = setup();
  await actions.AGENT();
  expect(entered()).toBe(1);
  expect(github.requests).toEqual([]);
});

const commitIn = (cwd: string, dir: string) => {
  git(cwd, 'worktree', 'add', '-q', dir, '-b', 'issue-12');
  commitChange(dir, '-m', 'Fix the thing');
};

// #1377: the branch's pull requests come from a REST read, which a 304 makes free.
const restPulls = (pulls: unknown[]) => (pulls as { number: number; headRefName: string; headRefOid: string; merged: boolean; closed: boolean; isDraft: boolean }[])
  .map(pr => ({ number: pr.number, head: { ref: pr.headRefName, sha: pr.headRefOid }, merged_at: pr.merged ? 'then' : null, state: pr.closed ? 'closed' : 'open', draft: pr.isDraft, html_url: '' }));

const delivering = (pulls: unknown[]) => fakeGitHub(({ url, body }) => {
  if (url.endsWith('/graphql')) {
    const query = String(body?.query);
    if (query.includes('RepositoryId')) { return { data: { repository: { id: 'R_1' } } }; }
    if (query.includes('PullRequestCreate')) { return { data: { createPullRequest: { pullRequest: { url: 'https://github.com/owner/name/pull/40' } } } }; }
    return { data: {} };
  }
  if (new URL(url).pathname.endsWith('/pulls')) { return restPulls(pulls); }
  if (url.endsWith('/pulls/40')) { return { node_id: 'PR_40', draft: false }; }
  return {};
});

const graphql = (requests: { url: string; body: Record<string, unknown> | undefined }[]) =>
  requests.filter(({ url }) => url.endsWith('/graphql')).map(({ body }) => String(body?.query).match(/(?:query|mutation) (?<name>\w+)/)?.groups?.name);

test("The issue's DELIVER pushes the branch and opens a PR that fixes the issue, with auto-merge on", async () => {
  const { cwd, origin, dir } = setup();
  commitIn(cwd, dir);
  const github = delivering([]);
  const target = issueAgent({ github: github.github, repo, cwd, issue: { number: 12, title: 'The thing is broken', labels: ['claim'] }, launch: async () => undefined });
  await target.deliver(dir);
  expect(git(origin, 'log', '-1', '--format=%s', 'issue-12')).toBe('Fix the thing');
  expect(graphql(github.requests)).toEqual(['RepositoryId', 'PullRequestCreate', 'EnableAutoMerge']);
  const created = github.requests.find(({ body }) => String(body?.query).includes('PullRequestCreate'));
  const { input } = (created?.body?.variables ?? {}) as { input: { headRefName: string; baseRefName: string; title: string; body: string } };
  expect(input).toMatchObject({ headRefName: 'issue-12', baseRefName: 'main', title: 'The thing is broken' });
  expect(input.body).toContain('Fixes #12');
  expect(github.requests.some(({ url }) => url.endsWith('/issues/40/labels'))).toBe(false);
  expect(target).toMatchObject({ branch: 'issue-12', from: 'main', stateFile: '.state/agent/agent.json', keepStateFile: true });
});

test("The issue's DELIVER labels the PR run-ci when the issue is labeled red", async () => {
  const { cwd, dir } = setup();
  commitIn(cwd, dir);
  const github = delivering([]);
  const target = issueAgent({ github: github.github, repo, cwd, issue: { number: 12, title: 'main is red', labels: ['red', 'claim'] }, launch: async () => undefined });
  await target.deliver(dir);
  const labeled = github.requests.find(({ url }) => url.endsWith('/issues/40/labels'));
  expect(labeled?.body?.labels).toEqual(['run-ci']);
});

test("The issue's DELIVER only pushes once its PR exists", async () => {
  const { cwd, origin, dir } = setup();
  commitIn(cwd, dir);
  const github = delivering([{ number: 40, headRefName: 'issue-12', headRefOid: 'x', merged: false, closed: false, isDraft: false }]);
  const target = issueAgent({ github: github.github, repo, cwd, issue: { number: 12, title: 't', labels: ['claim'] }, launch: async () => undefined });
  await target.deliver(dir);
  expect(git(origin, 'log', '-1', '--format=%s', 'issue-12')).toBe('Fix the thing');
  expect(graphql(github.requests)).toEqual([]);
});

// #1188: an agent that reworks the PR rewrites the body from the branch, so Kevin reviews the current summary.
test("The issue's DELIVER rewrites the open PR's body from the branch", async () => {
  const { cwd, dir } = setup();
  git(cwd, 'worktree', 'add', '-q', dir, '-b', 'issue-12');
  commitChange(dir, '-m', 'Fix the thing', '-m', 'The thing now returns early on empty input.');
  const github = delivering([{ number: 40, headRefName: 'issue-12', headRefOid: 'x', merged: false, closed: false, isDraft: false }]);
  const target = issueAgent({ github: github.github, repo, cwd, issue: { number: 12, title: 't', labels: ['claim'] }, launch: async () => undefined });
  await target.deliver(dir);
  const updated = github.requests.find(({ method, url }) => method === 'PATCH' && url.endsWith('/pulls/40'));
  expect(updated?.body?.body).toBe('The thing now returns early on empty input.\n\nFixes #12');
});

// #1188: the summary follows the agent's latest work, not the commit that opened the PR.
test("The issue's DELIVER takes the open PR's summary from the commits it pushes now", async () => {
  const { cwd, dir } = setup();
  git(cwd, 'worktree', 'add', '-q', dir, '-b', 'issue-12');
  commitChange(dir, '-m', 'Fix the thing', '-m', 'The thing now returns early on empty input.');
  git(dir, 'push', '-q', 'origin', 'issue-12');
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'Rework the thing', '-m', 'The thing now throws on empty input.');
  const github = delivering([{ number: 40, headRefName: 'issue-12', headRefOid: 'x', merged: false, closed: false, isDraft: false }]);
  const target = issueAgent({ github: github.github, repo, cwd, issue: { number: 12, title: 't', labels: ['claim'] }, launch: async () => undefined });
  await target.deliver(dir);
  const updated = github.requests.find(({ method, url }) => method === 'PATCH' && url.endsWith('/pulls/40'));
  expect(updated?.body?.body).toBe('The thing now throws on empty input.\n\nFixes #12');
});

// #1103: Kevin closing the PR unmerged rejects the change, so tf never opens another PR from those commits.
const closedUnmerged = (headRefOid: string) => ({ number: 40, headRefName: 'issue-12', headRefOid, merged: false, closed: true, isDraft: true });

test("The issue's DELIVER opens no new PR once the branch's PR closed unmerged", async () => {
  const { cwd, dir } = setup();
  commitIn(cwd, dir);
  const github = delivering([closedUnmerged(git(dir, 'rev-parse', 'HEAD'))]);
  const target = issueAgent({ github: github.github, repo, cwd, issue: { number: 12, title: 't', labels: ['claim'] }, launch: async () => undefined });
  await target.deliver(dir);
  expect(graphql(github.requests)).toEqual([]);
});

// #1115: with the issue still open, a PR closed unmerged gets a fresh attempt from origin/main, not a stuck issue.
const rejectedAndPushed = (cwd: string, dir: string) => {
  commitIn(cwd, dir);
  git(dir, 'push', '-q', 'origin', 'issue-12');
  git(dir, 'fetch', '-q', 'origin');
  const stateFile = path.join(dir, '.state/agent/agent.json');
  mkdirSync(path.dirname(stateFile), { recursive: true });
  writeFileSync(stateFile, JSON.stringify({ state: 'complete', tries: 1 }));
  return { rejected: git(dir, 'rev-parse', 'HEAD'), stateFile };
};

test("The issue's agent is not delivered while its branch holds the commits of a PR closed unmerged", async () => {
  const { cwd, dir } = setup();
  const { rejected } = rejectedAndPushed(cwd, dir);
  const github = delivering([closedUnmerged(rejected)]);
  const target = issueAgent({ github: github.github, repo, cwd, issue: { number: 12, title: 't', labels: ['claim'] }, launch: async () => undefined });
  expect(await target.delivered(dir)).toBe(false);
});

test("The issue's DELIVER resets a branch whose PR closed unmerged to origin/main and restarts the agent", async () => {
  const { cwd, origin, dir } = setup();
  const { rejected, stateFile } = rejectedAndPushed(cwd, dir);
  const github = delivering([closedUnmerged(rejected)]);
  const target = issueAgent({ github: github.github, repo, cwd, issue: { number: 12, title: 't', labels: ['claim'] }, launch: async () => undefined });
  await target.deliver(dir);
  expect(git(dir, 'rev-parse', 'HEAD')).toBe(git(dir, 'rev-parse', 'origin/main'));
  expect(git(origin, 'branch', '--list', 'issue-12')).toBe('');
  expect(JSON.parse(readFileSync(stateFile, 'utf8'))).toMatchObject({ state: 'not-started', tries: 1 });
  expect(graphql(github.requests)).toEqual([]);
});

test("The issue's DELIVER opens a new PR from new commits after a PR closed unmerged", async () => {
  const { cwd, origin, dir } = setup();
  const { rejected } = rejectedAndPushed(cwd, dir);
  git(dir, 'reset', '-q', '--hard', 'origin/main');
  git(dir, 'push', '-q', 'origin', '--delete', 'issue-12');
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'Fix the thing another way');
  const github = delivering([closedUnmerged(rejected)]);
  const target = issueAgent({ github: github.github, repo, cwd, issue: { number: 12, title: 't', labels: ['claim'] }, launch: async () => undefined });
  await target.deliver(dir);
  expect(graphql(github.requests)).toEqual(['RepositoryId', 'PullRequestCreate', 'EnableAutoMerge']);
  expect(git(origin, 'log', '-1', '--format=%s', 'issue-12')).toBe('Fix the thing another way');
});

// #1207: no pull request waits on Kevin, so a state machine change opens ready with auto-merge like any other.
test("The issue's DELIVER opens a ready PR with auto-merge even when a commit says it needs Kevin's approval", async () => {
  const { cwd, dir } = setup();
  git(cwd, 'worktree', 'add', '-q', dir, '-b', 'issue-12');
  changeMachine(dir);
  git(dir, 'commit', '-q', '-m', 'Add a state to the agent machine', '-m', "Needs Kevin's approval: changes the state machine");
  const github = delivering([]);
  const target = issueAgent({ github: github.github, repo, cwd, issue: { number: 12, title: 't', labels: ['claim'] }, launch: async () => undefined });
  await target.deliver(dir);
  expect(graphql(github.requests)).toEqual(['RepositoryId', 'PullRequestCreate', 'EnableAutoMerge']);
  const created = github.requests.find(({ body }) => String(body?.query).includes('PullRequestCreate'));
  const { input } = (created?.body?.variables ?? {}) as { input: { body: string; draft: boolean } };
  expect(input.draft).toBe(false);
  expect(input.body).not.toContain("Needs Kevin's approval");
  expect(input.body).toContain('Add a state to the agent machine');
  expect(input.body).toContain('Fixes #12');
});

// #251: the first commit's body is the PR's summary, ahead of the subjects it would otherwise repeat.
test("The issue's DELIVER opens the PR body with the first commit's body", async () => {
  const { cwd, dir } = setup();
  git(cwd, 'worktree', 'add', '-q', dir, '-b', 'issue-12');
  commitChange(dir, '-m', 'Fix the thing', '-m', 'The thing crashed on empty input, so it now returns early.');
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'Tidy the thing', '-m', 'A later body.');
  const github = delivering([]);
  const target = issueAgent({ github: github.github, repo, cwd, issue: { number: 12, title: 't', labels: ['claim'] }, launch: async () => undefined });
  await target.deliver(dir);
  const created = github.requests.find(({ body }) => String(body?.query).includes('PullRequestCreate'));
  const { input } = (created?.body?.variables ?? {}) as { input: { body: string } };
  expect(input.body).toBe('The thing crashed on empty input, so it now returns early.\n\nFixes #12');
});

// #1207: an approval line left in a commit no longer reaches the PR body.
test("The issue's DELIVER leaves an approval line out of the PR body", async () => {
  const { cwd, dir } = setup();
  git(cwd, 'worktree', 'add', '-q', dir, '-b', 'issue-12');
  changeMachine(dir);
  git(dir, 'commit', '-q', '-m', 'Add a state', '-m', 'Agents wait on review now.', '-m', "Needs Kevin's approval: changes the state machine");
  const github = delivering([]);
  const target = issueAgent({ github: github.github, repo, cwd, issue: { number: 12, title: 't', labels: ['claim'] }, launch: async () => undefined });
  await target.deliver(dir);
  const created = github.requests.find(({ body }) => String(body?.query).includes('PullRequestCreate'));
  const { input } = (created?.body?.variables ?? {}) as { input: { body: string } };
  expect(input.body).toBe('Agents wait on review now.\n\nFixes #12');
});

const readme = (lines: string[]) => ['# Issue', '', '```mermaid', 'flowchart TD', ...lines.map(line => `    ${line}`), '```', ''].join('\n');

// #867: a PR that changes a machine carries its diagram, Before and After, with what changed colored. #1207: every
// such PR, since none waits on approval.
test("The issue's DELIVER puts Before and After diagrams of a changed machine in the PR's body", async () => {
  const { cwd, dir } = setup();
  const file = 'packages/state-machines/issue/README.md';
  mkdirSync(path.join(cwd, path.dirname(file)), { recursive: true });
  writeFileSync(path.join(cwd, file), readme(['T[Tick] --> C{Closed?}', 'C -- yes --> X[CLOSE]', 'C -- no --> O[OLD]']));
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-q', '-m', 'Document the issue machine');
  git(cwd, 'push', '-q', 'origin', 'main');
  git(cwd, 'worktree', 'add', '-q', dir, '-b', 'issue-12');
  writeFileSync(path.join(dir, file), readme(['T[Tick] --> C{Closed?}', 'C -- yes --> X[CLOSE]', 'C -- no --> W[WAIT]']));
  git(dir, 'commit', '-q', '-am', 'Wait on an open issue');
  const github = delivering([]);
  const target = issueAgent({ github: github.github, repo, cwd, issue: { number: 12, title: 't', labels: ['claim'] }, launch: async () => undefined });
  await target.deliver(dir);
  const created = github.requests.find(({ body }) => String(body?.query).includes('PullRequestCreate'));
  const { input } = (created?.body?.variables ?? {}) as { input: { body: string; draft: boolean } };
  const before = readme(['T[Tick] --> C{Closed?}', 'C -- yes --> X[CLOSE]', 'C -- no --> O[OLD]']).split('```mermaid')[1]?.split('```')[0];
  expect(input.draft).toBe(false);
  expect(input.body).toContain(`### Before\n\n\`\`\`mermaid${before}\`\`\``);
  expect(input.body).toContain('### After');
  expect(input.body).toContain('C -- no --> W[WAIT]');
  expect(input.body).toContain('classDef changed fill:#fde047,stroke:#a16207,color:#000');
  expect(input.body).toContain('class W changed');
  expect(input.body).toContain('linkStyle 2 stroke:#eab308,stroke-width:3px');
  expect(input.body).not.toContain('linkStyle 0 ');
  expect(input.body).not.toContain('linkStyle 1 ');
  expect(input.body).toMatch(/Removed:.*O\[OLD\]/s);
  expect(input.body).toMatch(/Removed:.*C -- no --> O/s);
  expect(input.body).toContain('Fixes #12');
});

// #1481: a fixer that ends with no fix keeps to its own comment; tf never hands the red issue to Kevin.
const commentAs = async (labels: string[]) => {
  const { cwd, dir } = setup();
  const github = fakeGitHub(({ url }) => (url.endsWith('/labels') ? [] : {}));
  const actions = agentImplementor(issueAgent({ github: github.github, repo, cwd, issue: { number: 12, title: 'main is failing', labels }, launch: async () => undefined }));
  await actions.CREATE_WORKTREE();
  writeFileSync(path.join(dir, '.state/agent/comment.md'), "I couldn't find a failure to fix at d6e1750.");
  await actions.COMMENT();
  return String(github.requests.find(({ url }) => url.endsWith('/issues/12/comments'))?.body?.body);
};

test("The issue's COMMENT on a red issue posts the fixer's comment and doesn't ask Kevin", async () => {
  const body = await commentAs(['red', 'claim']);
  expect(body).toContain("I couldn't find a failure to fix at d6e1750.");
  expect([askedKevin([body]), body.includes('Kevin, this needs you')]).toEqual([false, false]);
});

test("The issue's COMMENT on an issue that isn't red doesn't ask Kevin", async () => {
  expect(askedKevin([await commentAs(['claim'])])).toBe(false);
});
