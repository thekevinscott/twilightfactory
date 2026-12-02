import { cpSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, vi } from 'vitest';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';

// The main chat's fake model answers from chat.fixture and the issue agent's from llm.fixture, so each keeps its own sequence.
const agentDir = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-agent-'));
  cpSync(fileURLToPath(new URL('../../../fixtures/issue-agent/chat-agent', import.meta.url)), dir, { recursive: true });
  return dir;
};

interface Message { role: string; content: string | { type: string; text?: string }[] }
interface Turn { url: string; body: string }
const text = ({ content }: Message) => (typeof content === 'string' ? content : content.map(part => part.text ?? '').join(''));
const messages = ({ body }: { body: string }): Message[] => JSON.parse(body).messages;

const isAgent = ({ url }: { url: string }) => url.startsWith('https://llm.fixture/');
const isChat = ({ url }: { url: string }) => url.startsWith('https://chat.fixture/');
const users = (turn: Turn) => messages(turn).filter(({ role }) => role === 'user').map(text);
const toolResults = (turn: Turn) => messages(turn).filter(({ role }) => role === 'tool').map(text).join('\n');
const toolCount = (turn: Turn) => messages(turn).filter(({ role }) => role === 'tool').length;

const ISSUE_URL = 'https://github.com/thekevinscott/twilightfactory/issues/91';

const start = async (terminal: Parameters<typeof startTf>[0], fixture: string, log: string, token: string) => {
  const { term } = await startTf(terminal, {
    fixture,
    log,
    env: { GH_TOKEN: token, PI_CODING_AGENT_DIR: agentDir(), TF_REFRESH_MS: '200' },
    cols: 120,
    rows: 40,
  });
  await expectTerminal(term.getByText(/#91\s+📥/)).toBeVisible({ timeout: 15_000 });
  return term;
};

// The chat model calls tf_dispatch on #91; the agent stops at once, and #91's fix PR #95 has merged, so tf leaves it stopped.
test('Asked in the main chat, tf starts an agent on the issue', async ({ terminal }) => {
  const requests = await proxyRequests();
  const term = await start(terminal, 'issue-agent/orchestrator-dispatch', requests.log, 'gho_orchestrator_dispatch');
  term.write('Start an agent on #91\r');
  const first = await requests.next(isAgent);
  expect(users(first)[0]).toContain(ISSUE_URL);
  const reply = await requests.next(turn => isChat(turn) && toolResults(turn) !== '');
  expect(toolResults(reply)).toContain('Started an agent on #91');
}, 45_000);

// The second chat message makes the chat model call tf_tell_agent on #91, which resumes the agent's own session.
test("The main chat passes Kevin's answer to the agent on the issue", async ({ terminal }) => {
  const requests = await proxyRequests();
  const term = await start(terminal, 'issue-agent/orchestrator-dispatch', requests.log, 'gho_orchestrator_tell');
  term.write('Start an agent on #91\r');
  await requests.next(isAgent);
  // tf looks for the agent's fix PR only once the agent has stopped.
  await requests.next(({ url, body }) => url.endsWith('/graphql') && String(body).includes('FixPullRequests'));
  await requests.next(turn => isChat(turn) && toolResults(turn) !== '');
  term.write('Tell it to use option B\r');
  const reply = await requests.next(turn => isChat(turn) && toolCount(turn) >= 2);
  expect(toolResults(reply)).toContain('Sent to the agent on #91');
  const resumed = await requests.next(turn => isAgent(turn) && users(turn).length >= 2);
  expect(users(resumed)[0]).toContain(ISSUE_URL);
  expect(users(resumed).at(-1)).toContain('Kevin says: use option B');
}, 60_000);

// The no-PR fixture: tf resumes the agent three times, then comments on #91 for Kevin. The chat model then calls tf_status.
test('tf_status shows an agent that is waiting on Kevin', async ({ terminal }) => {
  const requests = await proxyRequests();
  const term = await start(terminal, 'issue-agent/orchestrator-asked', requests.log, 'gho_orchestrator_asked');
  // #91 is the newest open issue, so Up from the input box selects it.
  term.keyUp();
  await vi.waitFor(() => {
    const [cell] = term.getByText('#91').cells;
    // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall has no public way to read a cell's reverse-video flag
    if (cell === undefined || !term._getCharAt(cell.row, cell.col).reverse) { throw new Error('#91 is not selected'); }
  });
  term.write('a');
  await requests.next(({ method, url }) => method === 'POST' && url.endsWith('/issues/91/comments'));
  term.write("What's the status?\r");
  const reply = await requests.next(turn => isChat(turn) && toolResults(turn) !== '');
  expect(toolResults(reply)).toContain('agent on #91 is waiting on Kevin');
}, 90_000);
