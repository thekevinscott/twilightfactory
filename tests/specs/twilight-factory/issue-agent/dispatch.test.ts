import { cpSync, mkdtempSync } from 'node:fs';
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
const selectNewest = async (terminal: Parameters<typeof startTf>[0], fixture: string, log: string, token: string) => {
  const { term } = await startTf(terminal, {
    fixture,
    log,
    env: { GH_TOKEN: token, PI_CODING_AGENT_DIR: agentDir(), TF_REFRESH_MS: '200' },
    cols: 120,
    rows: 40,
  });
  await expectTerminal(term.getByText(/#91\s+🟢/)).toBeVisible({ timeout: 15_000 });
  term.keyUp();
  await vi.waitFor(() => {
    if (highlighted(term).join() !== '#91') { throw new Error('#91 is not selected'); }
  });
  return term;
};

// The fake model's first turn runs `sleep 5` and its second stops. #91's fix PR #95 has merged, so the agent is done.
test('a on an issue row starts an agent on that issue and marks the row 🟠 while it works', async ({ terminal }) => {
  const requests = await proxyRequests();
  const term = await selectNewest(terminal, 'issue-agent/working', requests.log, 'gho_issue_agent_start');
  term.write('a');
  await expectTerminal(term.getByText(/#91\s+🟠\s+Open and in review/)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/#90\s+🟢\s+Open since last week/)).toBeVisible();
  const first = await requests.next(isAgent);
  expect(conversation(first).task).toContain(ISSUE_URL);
}, 45_000);

test('a again on an issue that already has an agent starts nothing', async ({ terminal }) => {
  const requests = await proxyRequests();
  const term = await selectNewest(terminal, 'issue-agent/working', requests.log, 'gho_issue_agent_twice');
  term.write('a');
  await expectTerminal(term.getByText(/#91\s+🟠/)).toBeVisible({ timeout: 15_000 });
  term.write('a');
  expect(highlighted(term)).toEqual(['#91']);
  await expectTerminal(term.getByText(/#91\s+🟢/)).toBeVisible({ timeout: 20_000 });
  expect(sessionStarts(requests.log)).toHaveLength(1);
}, 45_000);

test('The bottom rule shows the a key while an issue row is selected', async ({ terminal }) => {
  const requests = await proxyRequests();
  const term = await selectNewest(terminal, 'issue-agent/working', requests.log, 'gho_issue_agent_hint');
  await expectTerminal(term.getByText('a agent')).toBeVisible();
});

// The fake model stops on every turn, so each session ends after one request, and no pull request fixes #91.
test('When the agent ends without a PR that fixes the issue, tf resumes the same session', async ({ terminal }) => {
  const requests = await proxyRequests();
  const term = await selectNewest(terminal, 'issue-agent/no-pr', requests.log, 'gho_issue_agent_no_pr');
  term.write('a');
  await requests.next(() => agentTurns(requests.log).length >= 2);
  const { task, replies, message } = conversation(agentTurns(requests.log)[1]!);
  expect(task).toContain(ISSUE_URL);
  expect(replies).toContain('Filed nothing; this is a fake model.');
  expect(message).toContain('#91');
}, 60_000);

// Open PR #95 from issue-91 fixes #91, and its pr-tests.yml run 12 at its head failed.
test('When the agent\'s PR goes red, tf resumes the same session with that run', async ({ terminal }) => {
  const requests = await proxyRequests();
  const term = await selectNewest(terminal, 'issue-agent/pr-run-red', requests.log, 'gho_issue_agent_pr_red');
  term.write('a');
  await requests.next(() => agentTurns(requests.log).length >= 2);
  const { task, message } = conversation(agentTurns(requests.log)[1]!);
  expect(task).toContain(ISSUE_URL);
  expect(message).toContain('https://github.com/thekevinscott/twilightfactory/actions/runs/12');
  expect(message).toContain('#95');
}, 60_000);

test('After three resumes without a green PR, tf comments on the issue and stops resuming', async ({ terminal }) => {
  const requests = await proxyRequests();
  const term = await selectNewest(terminal, 'issue-agent/no-pr', requests.log, 'gho_issue_agent_cap');
  term.write('a');
  const comment = await requests.next(({ method, url }) => method === 'POST' && url.endsWith('/issues/91/comments'));
  expect(JSON.parse(comment.body).body).toContain('Kevin');
  expect(agentTurns(requests.log)).toHaveLength(4);
  const isRuns = ({ url }: { url: string }) => url.includes('/actions/workflows/tests.yml/runs');
  const refreshes = requestLog(requests.log).filter(isRuns).length;
  await vi.waitFor(() => {
    if (requestLog(requests.log).filter(isRuns).length < refreshes + 10) { throw new Error('too few refreshes'); }
  }, { timeout: 10_000 });
  expect(agentTurns(requests.log)).toHaveLength(4);
  expect(requestLog(requests.log).filter(({ method, url }) => method === 'POST' && url.endsWith('/issues/91/comments'))).toHaveLength(1);
}, 90_000);
