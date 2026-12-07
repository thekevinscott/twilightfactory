import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { issueAgent } from '../../../../packages/twilight-factory/src/implementors/issue.ts';
import { checkout, fakeGitHub, git, repo } from './fakes.ts';

// #1189: whether a PR needs Kevin's approval followed its diff against main. #1207: no PR waits on him, so every one
// opens ready with auto-merge, and a draft left waiting from before goes ready on its next push.

const MACHINE = 'packages/state-machines/issue/src/issue.ts';
const STATE_MACHINE = "Needs Kevin's approval: changes the state machine";
const STORED_STATE = "Needs Kevin's approval: adds stored state";

const setup = () => {
  const { cwd } = checkout();
  mkdirSync(path.join(cwd, path.dirname(MACHINE)), { recursive: true });
  writeFileSync(path.join(cwd, MACHINE), 'export const state = "WAIT";\n');
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-q', '-m', 'Add the issue machine');
  git(cwd, 'push', '-q', 'origin', 'main');
  const dir = path.join(cwd, '.worktrees', 'issue-12');
  git(cwd, 'worktree', 'add', '-q', dir, '-b', 'issue-12');
  return { cwd, dir };
};

const change = (dir: string, file: string, text: string, ...message: string[]) => {
  mkdirSync(path.join(dir, path.dirname(file)), { recursive: true });
  writeFileSync(path.join(dir, file), text);
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', ...message.flatMap(line => ['-m', line]));
};

const delivering = (pulls: unknown[], draft = false) => fakeGitHub(({ url, body }) => {
  if (url.endsWith('/graphql')) {
    const query = String(body?.query);
    if (query.includes('IssuePullRequests')) { return { data: { repository: { issue: { closedByPullRequestsReferences: { nodes: pulls } } } } }; }
    if (query.includes('RepositoryId')) { return { data: { repository: { id: 'R_1' } } }; }
    if (query.includes('PullRequestCreate')) { return { data: { createPullRequest: { pullRequest: { url: 'https://github.com/owner/name/pull/40' } } } }; }
    return { data: {} };
  }
  if (url.endsWith('/pulls/40')) { return { node_id: 'PR_40', draft, body: `${STATE_MACHINE}\n\nFixes #12` }; }
  return {};
});

const graphql = (requests: { url: string; body: Record<string, unknown> | undefined }[]) =>
  requests.filter(({ url }) => url.endsWith('/graphql')).map(({ body }) => String(body?.query).match(/(?:query|mutation) (?<name>\w+)/)?.groups?.name);

const deliver = async (dir: string, cwd: string, github: ReturnType<typeof fakeGitHub>) => {
  const target = issueAgent({ github: github.github, repo, cwd, issue: { number: 12, title: 't', labels: ['claim'] }, launch: async () => undefined });
  await target.deliver(dir);
  const created = github.requests.find(({ body }) => String(body?.query).includes('PullRequestCreate'));
  return (created?.body?.variables as { input?: { draft: boolean; body: string } } | undefined)?.input;
};

const openDraft = { number: 40, url: 'https://github.com/owner/name/pull/40', headRefName: 'issue-12', headRefOid: 'x', merged: false, closed: false, isDraft: true };

test("The issue's DELIVER opens a ready PR with auto-merge when a reworked branch no longer changes the machine", async () => {
  const { cwd, dir } = setup();
  change(dir, MACHINE, 'export const state = "GO";\n', 'Go on an open issue', STATE_MACHINE);
  change(dir, MACHINE, 'export const state = "WAIT";\n', 'Drop the machine change');
  change(dir, 'packages/twilight-factory/src/claim.ts', 'export const claim = 1;\n', 'Claim by comment');
  const github = delivering([]);
  const input = await deliver(dir, cwd, github);
  expect(input?.draft).toBe(false);
  expect(input?.body.startsWith("Needs Kevin's approval")).toBe(false);
  expect(graphql(github.requests)).toEqual(['IssuePullRequests', 'RepositoryId', 'PullRequestCreate', 'EnableAutoMerge']);
});

test("The issue's DELIVER opens a ready PR with auto-merge when the branch changes the machine", async () => {
  const { cwd, dir } = setup();
  change(dir, MACHINE, 'export const state = "GO";\n', 'Go on an open issue', STATE_MACHINE);
  const github = delivering([]);
  const input = await deliver(dir, cwd, github);
  expect(input?.draft).toBe(false);
  expect(graphql(github.requests)).toEqual(['IssuePullRequests', 'RepositoryId', 'PullRequestCreate', 'EnableAutoMerge']);
});

test("The issue's DELIVER opens a ready PR with auto-merge when the branch writes new stored state", async () => {
  const { cwd, dir } = setup();
  change(dir, 'packages/twilight-factory/src/flag.ts', 'await writeFile(file, JSON.stringify({ commented: true }));\n', 'Store a flag', STORED_STATE);
  const github = delivering([]);
  const input = await deliver(dir, cwd, github);
  expect(input?.draft).toBe(false);
  expect(input?.body.startsWith("Needs Kevin's approval")).toBe(false);
  expect(graphql(github.requests)).toEqual(['IssuePullRequests', 'RepositoryId', 'PullRequestCreate', 'EnableAutoMerge']);
});

test("The issue's DELIVER marks a draft ready with auto-merge once a rework drops what needed approval", async () => {
  const { cwd, dir } = setup();
  change(dir, MACHINE, 'export const state = "GO";\n', 'Go on an open issue', STATE_MACHINE);
  change(dir, MACHINE, 'export const state = "WAIT";\n', 'Drop the machine change');
  const github = delivering([openDraft], true);
  await deliver(dir, cwd, github);
  expect(graphql(github.requests)).toEqual(['IssuePullRequests', 'MarkPullRequestReady', 'EnableAutoMerge']);
});

test("The issue's DELIVER marks a draft waiting on approval ready with auto-merge while the branch still changes the machine", async () => {
  const { cwd, dir } = setup();
  change(dir, MACHINE, 'export const state = "GO";\n', 'Go on an open issue', STATE_MACHINE);
  const github = delivering([openDraft], true);
  await deliver(dir, cwd, github);
  expect(graphql(github.requests)).toEqual(['IssuePullRequests', 'MarkPullRequestReady', 'EnableAutoMerge']);
});
