/**
 * An issue agent's finished commits are pushed and open its pull request (#251, #1188, #1359, #1802). These specs once
 * called tf's delivery code with a fake GitHub; they now drive `tf run` against a bare origin and fixture GitHub, and read
 * what reached the origin and which requests tf sent (#2370).
 */
import { expect, test } from 'vitest';
import {
  change,
  created,
  delivery,
  deliveryCalls,
  git,
  ISSUE_STATE,
  issueEntry,
  moreTicks,
  poll,
  readState,
  remoteHead,
  runLoop,
  sentTo,
  worktree,
  writeState,
} from './delivery-loop.ts';

/**
 * The pull request targets main from `issue-12`, takes the issue's title, opens ready and says `Fixes #12`, so merging
 * it closes the issue (#1207). Without trains, auto-merge goes on right after (#913). A `red` issue's pull request gets
 * no label (#1808). The models behind the commits go in one `Model:` line, each named once in order (#1359).
 */
test.skip("An issue agent's commits are pushed and open a pull request that fixes the issue, names its models and has auto-merge on", async () => {
  const { origin, checkout, fixture, branchPulls } = delivery({ issue: issueEntry({ labels: ['claim', 'red'] }) });
  const dir = worktree(checkout);
  change(dir, 'a.txt', 'a\n', 'Fix the thing', 'Model: anthropic/claude-opus-5-5');
  change(dir, 'b.txt', 'b\n', 'Test the thing', 'Model: anthropic/claude-sonnet-5');
  const head = change(dir, 'c.txt', 'c\n', 'Tidy the thing', 'Model: anthropic/claude-opus-5-5');
  writeState(dir, ISSUE_STATE, { state: 'complete', tries: 1 });
  const loop = await runLoop(checkout, fixture.dir);
  await expect.poll(() => created(loop.sent()).length, poll).toBeGreaterThan(0);
  branchPulls([{ sha: head }]);
  expect(remoteHead(origin, 'issue-12')).toBe(head);
  const [input] = created(loop.sent());
  expect(input).toMatchObject({ headRefName: 'issue-12', baseRefName: 'main', title: 'Issue 12', draft: false });
  expect(input?.body).toContain('Fixes #12');
  expect(input?.body).toMatch(/^Model: anthropic\/claude-opus-5-5, anthropic\/claude-sonnet-5$/m);
  await expect.poll(() => deliveryCalls(loop.sent()).slice(0, 3), poll).toEqual(['RepositoryId', 'PullRequestCreate', 'EnableAutoMerge']);
  expect(sentTo(loop.sent(), 'POST', '/issues/40/labels')).toEqual([]);
}, 90_000);

/**
 * Under trains, a train lands the pull request, so tf opens it ready without auto-merge (#1802, #1864). The loop once
 * never passed the merge setting to delivery, and a pull request landed beside its train, untested with its batch. The
 * whole path runs here: claim, worktree, agent start, the agent's commit, delivery.
 */
test.skip('Under merge = train, an issue agent that finishes opens a ready pull request that fixes the issue, without auto-merge', async () => {
  const { origin, checkout, fixture, branchPulls } = delivery({ merge: 'train', issue: issueEntry() });
  const loop = await runLoop(checkout, fixture.dir, { mod: true });
  const dir = `${checkout}/.worktrees/issue-12`;
  await expect.poll(() => readState(dir, ISSUE_STATE)?.state, poll).toBe('working');
  const head = change(dir, 'fix.txt', 'fix\n', 'Fix the thing');
  writeState(dir, ISSUE_STATE, { ...readState(dir, ISSUE_STATE), state: 'complete' });
  await expect.poll(() => created(loop.sent()).length, poll).toBeGreaterThan(0);
  branchPulls([{ sha: head }]);
  expect(remoteHead(origin, 'issue-12')).toBe(head);
  const [input] = created(loop.sent());
  expect(input).toMatchObject({ headRefName: 'issue-12', baseRefName: 'main', draft: false });
  expect(input?.body).toContain('Fixes #12');
  await moreTicks(loop.sent);
  expect(deliveryCalls(loop.sent())).not.toContain('EnableAutoMerge');
  expect(deliveryCalls(loop.sent())).not.toContain('MergePullRequest');
}, 90_000);

/** With its pull request open, delivery is a push and a new body, never a second pull request for the same branch (#1188). */
test.skip("An issue agent's new commits go to its open pull request, whose body is rewritten from the branch", async () => {
  const { origin, checkout, fixture, branchPulls } = delivery({ issue: issueEntry() });
  const dir = worktree(checkout);
  const first = change(dir, 'a.txt', 'a\n', 'Fix the thing', 'The thing now returns early on empty input.');
  git(dir, 'push', '-q', 'origin', 'HEAD:refs/heads/issue-12');
  branchPulls([{ sha: first }]);
  const head = change(dir, 'b.txt', 'b\n', 'Rework the thing', 'The thing now throws on empty input.');
  writeState(dir, ISSUE_STATE, { state: 'complete', tries: 1 });
  const loop = await runLoop(checkout, fixture.dir);
  await expect.poll(() => sentTo(loop.sent(), 'PATCH', '/pulls/40').length, poll).toBeGreaterThan(0);
  branchPulls([{ sha: head }]);
  expect(remoteHead(origin, 'issue-12')).toBe(head);
  // The summary follows the agent's latest work, not the commit that opened the pull request.
  expect(sentTo(loop.sent(), 'PATCH', '/pulls/40')[0]?.body).toBe('The thing now throws on empty input.\n\nFixes #12');
  await moreTicks(loop.sent);
  expect(created(loop.sent())).toEqual([]);
}, 90_000);

const firstBody = async (commits: (dir: string) => void) => {
  const { checkout, fixture, branchPulls } = delivery({ issue: issueEntry() });
  const dir = worktree(checkout);
  commits(dir);
  writeState(dir, ISSUE_STATE, { state: 'complete', tries: 1 });
  const loop = await runLoop(checkout, fixture.dir);
  // biome-ignore lint/suspicious/noMisplacedAssertion: called only from inside tests.
  await expect.poll(() => created(loop.sent()).length, poll).toBeGreaterThan(0);
  branchPulls([{ sha: git(dir, 'rev-parse', 'HEAD') }]);
  return created(loop.sent())[0];
};

/** The first commit's body is the pull request's summary, ahead of the subjects it would otherwise repeat (#251). */
test.skip("A new pull request's body opens with the first commit's body", async () => {
  const input = await firstBody(dir => {
    change(dir, 'a.txt', 'a\n', 'Fix the thing', 'The thing crashed on empty input, so it now returns early.');
    git(dir, 'commit', '-q', '--allow-empty', '-m', 'Tidy the thing', '-m', 'A later body.');
  });
  expect(input?.body).toBe('The thing crashed on empty input, so it now returns early.\n\nFixes #12');
}, 90_000);

/**
 * No pull request waits on Kevin, so one whose commit still says it needs his approval opens ready like any other, and
 * the approval line never reaches its body (#1207).
 */
test.skip("A commit's approval line stays out of the pull request, which opens ready", async () => {
  const input = await firstBody(dir => {
    change(dir, 'a.txt', 'a\n', 'Add a state', 'Agents wait on review now.', "Needs Kevin's approval: changes the state machine");
  });
  expect(input?.draft).toBe(false);
  expect(input?.body).toBe('Agents wait on review now.\n\nFixes #12');
}, 90_000);

const readme = (lines: string[]) => ['# Issue', '', '```mermaid', 'flowchart TD', ...lines.map(line => `    ${line}`), '```', ''].join('\n');

/** A pull request that changes a machine carries its diagram, Before and After, with what changed colored (#867, #1207). */
test.skip("A pull request that changes a machine's diagram carries it Before and After", async () => {
  const file = 'packages/state-machines/issue/README.md';
  const old = ['T[Tick] --> C{Closed?}', 'C -- yes --> X[CLOSE]', 'C -- no --> O[OLD]'];
  const { checkout, fixture, branchPulls } = delivery({ issue: issueEntry() });
  change(checkout, file, readme(old), 'Document the issue machine');
  git(checkout, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
  git(checkout, 'fetch', '-q', 'origin');
  const dir = worktree(checkout);
  const head = change(dir, file, readme(['T[Tick] --> C{Closed?}', 'C -- yes --> X[CLOSE]', 'C -- no --> W[WAIT]']), 'Wait on an open issue');
  writeState(dir, ISSUE_STATE, { state: 'complete', tries: 1 });
  const loop = await runLoop(checkout, fixture.dir);
  await expect.poll(() => created(loop.sent()).length, poll).toBeGreaterThan(0);
  branchPulls([{ sha: head }]);
  const body = created(loop.sent())[0]?.body ?? '';
  const before = readme(old).split('```mermaid')[1]?.split('```')[0];
  expect(body).toContain(`### Before\n\n\`\`\`mermaid${before}\`\`\``);
  expect(body).toContain('### After');
  expect(body).toContain('C -- no --> W[WAIT]');
  expect(body).toContain('classDef changed fill:#fde047,stroke:#a16207,color:#000');
  expect(body).toContain('class W changed');
  expect(body).toContain('linkStyle 2 stroke:#eab308,stroke-width:3px');
  expect(body).not.toContain('linkStyle 0 ');
  expect(body).not.toContain('linkStyle 1 ');
  expect(body).toMatch(/Removed:.*O\[OLD\]/s);
  expect(body).toMatch(/Removed:.*C -- no --> O/s);
  expect(body).toContain('Fixes #12');
}, 90_000);

/**
 * An issue agent keeps its state file, so a push that goes through must drop the reason an earlier push was refused
 * (#1383). Otherwise the next restart sends the agent after a refusal that no longer applies.
 */
test.skip('A delivered push drops the old refusal from the state file', async () => {
  const { checkout, fixture, branchPulls } = delivery({ issue: issueEntry() });
  const dir = worktree(checkout);
  const head = change(dir, 'a.txt', 'a\n', 'Fix the thing');
  writeState(dir, ISSUE_STATE, { state: 'complete', tries: 1, refused: 'lint: tab.ts is unformatted' });
  const loop = await runLoop(checkout, fixture.dir);
  await expect.poll(() => created(loop.sent()).length, poll).toBeGreaterThan(0);
  branchPulls([{ sha: head }]);
  await expect.poll(() => readState(dir, ISSUE_STATE), poll).toEqual({ state: 'complete', tries: 1 });
}, 90_000);
