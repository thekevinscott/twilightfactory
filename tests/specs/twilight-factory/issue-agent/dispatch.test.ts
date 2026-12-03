import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, vi } from 'vitest';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';

type Term = Awaited<ReturnType<typeof startTf>>['term'];

const agentDir = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-agent-'));
  cpSync(fileURLToPath(new URL('../../../fixtures/issue-agent/agent', import.meta.url)), dir, { recursive: true });
  return dir;
};

interface Message { role: string; content: string | { type: string; text?: string }[] }
const text = ({ content }: Message) => (typeof content === 'string' ? content : content.map(part => part.text ?? '').join(''));
const messages = ({ body }: { body: string }): Message[] => JSON.parse(body).messages;

const isAgent = ({ url }: { url: string }) => url.startsWith('https://llm.fixture/');
const agentTurns = (log: string) => requestLog(log).filter(isAgent);
// A new session's first turn has no reply of the model's in it yet.
const sessionStarts = (log: string) => agentTurns(log).filter(turn => messages(turn).every(({ role }) => role !== 'assistant'));
const conversation = (turn: { body: string }) => {
  const history = messages(turn);
  const users = history.filter(({ role }) => role === 'user').map(text);
  return { task: users[0], replies: history.filter(({ role }) => role === 'assistant').map(text), message: users.at(-1) };
};

const ISSUE_URL = 'https://github.com/thekevinscott/twilightfactory/issues/91';
const ROWS = ['#90', '#91'];
const highlighted = (term: Term) =>
  ROWS.filter(number => {
    const [cell] = term.getByText(number).cells;
    // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall has no public way to read a cell's reverse-video flag
    return cell !== undefined && term._getCharAt(cell.row, cell.col).reverse;
  });

// #91 is the newest open issue, so Up from the input box selects it.
const selectNewest = async (terminal: Parameters<typeof startTf>[0], fixture: string, log: string, token: string, cwd = gitRepo()) => {
  const { term } = await startTf(terminal, {
    fixture,
    log,
    cwd,
    env: { GH_TOKEN: token, PI_CODING_AGENT_DIR: agentDir(), TF_REFRESH_MS: '200' },
    cols: 120,
    rows: 40,
  });
  await expectTerminal(term.getByText(/#91\s+●/)).toBeVisible({ timeout: 15_000 });
  term.keyUp();
  await vi.waitFor(() => {
    if (highlighted(term).join() !== '#91') { throw new Error('#91 is not selected'); }
  });
  return term;
};

// The fake model's first turn runs `sleep 5` and its second stops. #91's fix PR #95 has merged, so the agent is done.
test('a on an issue row starts an agent on that issue and marks the row 🟡 while it works', async ({ terminal }) => {
  const requests = await proxyRequests();
  const term = await selectNewest(terminal, 'issue-agent/working', requests.log, 'gho_issue_agent_start');
  term.write('a');
  await expectTerminal(term.getByText(/#91\s+🟡\s+Open and in review/)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/#90\s+●\s+Open since last week/)).toBeVisible();
  const first = await requests.next(isAgent);
  expect(conversation(first).task).toContain(ISSUE_URL);
}, 45_000);

test('a again on an issue that already has an agent starts nothing', async ({ terminal }) => {
  const requests = await proxyRequests();
  const term = await selectNewest(terminal, 'issue-agent/working', requests.log, 'gho_issue_agent_twice');
  term.write('a');
  await expectTerminal(term.getByText(/#91\s+🟡/)).toBeVisible({ timeout: 15_000 });
  term.write('a');
  expect(highlighted(term)).toEqual(['#91']);
  await expectTerminal(term.getByText(/#91\s+●/)).toBeVisible({ timeout: 20_000 });
  expect(sessionStarts(requests.log)).toHaveLength(1);
}, 45_000);

test('The bottom rule shows the a key while an issue row is selected', async ({ terminal }) => {
  const requests = await proxyRequests();
  const term = await selectNewest(terminal, 'issue-agent/working', requests.log, 'gho_issue_agent_hint');
  await expectTerminal(term.getByText('a agent')).toBeVisible();
});

test('a starts the agent in its own worktree, .worktrees/issue-<N> on branch issue-<N>', async ({ terminal }) => {
  const requests = await proxyRequests();
  const cwd = gitRepo();
  const term = await selectNewest(terminal, 'issue-agent/working', requests.log, 'gho_issue_agent_worktree', cwd);
  term.write('a');
  await requests.next(isAgent);
  const dir = path.join(cwd, '.worktrees', 'issue-91');
  expect(existsSync(dir)).toBe(true);
  expect(execFileSync('git', ['branch', '--show-current'], { cwd: dir, encoding: 'utf8' }).trim()).toBe('issue-91');
}, 45_000);

// The fake model stops on every turn, so each session ends after one request, and no pull request fixes #91.
test('When the agent ends without a PR that fixes the issue, tf starts a new agent in its worktree', async ({ terminal }) => {
  const requests = await proxyRequests();
  const term = await selectNewest(terminal, 'issue-agent/no-pr', requests.log, 'gho_issue_agent_no_pr');
  term.write('a');
  await requests.next(() => sessionStarts(requests.log).length >= 2);
  const { task, replies, message } = conversation(sessionStarts(requests.log)[1]!);
  expect(task).toContain(ISSUE_URL);
  expect(replies).not.toContain('Filed nothing; this is a fake model.');
  expect(message).toContain('#91');
}, 60_000);

// The worktree outlives tf, so an agent tf no longer runs is replaced without a second `a`.
test('On start, tf starts a new agent in an issue worktree it finds with no agent at work', async ({ terminal }) => {
  const requests = await proxyRequests();
  const cwd = gitRepo();
  execFileSync('git', ['worktree', 'add', '-q', '.worktrees/issue-91', '-b', 'issue-91', 'origin/main'], { cwd });
  await selectNewest(terminal, 'issue-agent/no-pr', requests.log, 'gho_issue_agent_found', cwd);
  const first = await requests.next(isAgent);
  expect(conversation(first).task).toContain(ISSUE_URL);
  expect(conversation(first).task).toContain('take over');
}, 45_000);

// Open PR #95 from issue-91 fixes #91, and its pr-tests.yml run 12 at its head failed.
test('When the agent\'s PR goes red, tf starts a new agent with that run', async ({ terminal }) => {
  const requests = await proxyRequests();
  const term = await selectNewest(terminal, 'issue-agent/pr-run-red', requests.log, 'gho_issue_agent_pr_red');
  term.write('a');
  await requests.next(() => sessionStarts(requests.log).length >= 2);
  const { task, message } = conversation(sessionStarts(requests.log)[1]!);
  expect(task).toContain(ISSUE_URL);
  expect(message).toContain('https://github.com/thekevinscott/twilightfactory/actions/runs/12');
  expect(message).toContain('#95');
}, 60_000);

// No PR closes #91, but open draft #96 says `Refs #91` and starts with "Needs Kevin's approval" (#518).
test('When the agent\'s draft PR waits on Kevin\'s approval, tf hands the issue to Kevin and starts no new agent', async ({ terminal }) => {
  const requests = await proxyRequests();
  const term = await selectNewest(terminal, 'issue-agent/awaiting-approval', requests.log, 'gho_issue_agent_awaiting');
  term.write('a');
  await requests.next(isAgent);
  await expectTerminal(term.getByText(/#91\s+🙋/)).toBeVisible({ timeout: 20_000 });
  const isFixLookup = ({ body }: { body: string }) => body.includes('FixPullRequests');
  const lookups = requestLog(requests.log).filter(isFixLookup).length;
  await vi.waitFor(() => {
    if (requestLog(requests.log).filter(isFixLookup).length < lookups + 5) { throw new Error('too few refreshes'); }
  }, { timeout: 10_000 });
  expect(sessionStarts(requests.log)).toHaveLength(1);
  const isComment = ({ method, url }: { method: string; url: string }) => method === 'POST' && url.endsWith('/issues/91/comments');
  expect(requestLog(requests.log).filter(isComment)).toHaveLength(0);
}, 60_000);

const isAsk = ({ method, url, body }: { method: string; url: string; body: string }) =>
  method === 'POST' && url.endsWith('/issues/91/comments') && body.includes('<!-- tf:asked -->');

test('After three new agents without a green PR, tf comments on the issue and starts no more', async ({ terminal }) => {
  const requests = await proxyRequests();
  const term = await selectNewest(terminal, 'issue-agent/no-pr', requests.log, 'gho_issue_agent_cap');
  term.write('a');
  const comment = await requests.next(isAsk);
  expect(JSON.parse(comment.body).body).toContain('Kevin');
  expect(agentTurns(requests.log)).toHaveLength(4);
  const isRuns = ({ url }: { url: string }) => url.includes('/actions/workflows/tests.yml/runs');
  const refreshes = requestLog(requests.log).filter(isRuns).length;
  await vi.waitFor(() => {
    if (requestLog(requests.log).filter(isRuns).length < refreshes + 10) { throw new Error('too few refreshes'); }
  }, { timeout: 10_000 });
  expect(agentTurns(requests.log)).toHaveLength(4);
  expect(requestLog(requests.log).filter(isAsk)).toHaveLength(1);
}, 90_000);

// #514: the issue list shows an issue whose agents ran out of tries as needing Kevin.
test('Once tf asks Kevin about an issue whose agents got no green PR, its row shows 🙋', async ({ terminal }) => {
  const requests = await proxyRequests();
  const term = await selectNewest(terminal, 'issue-agent/no-pr', requests.log, 'gho_issue_agent_cap_row');
  term.write('a');
  await requests.next(isAsk);
  await expectTerminal(term.getByText(/#91\s+🙋/)).toBeVisible({ timeout: 15_000 });
}, 90_000);
