import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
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
const isSessionStart = (turn: { body: string }) => messages(turn).every(({ role }) => role !== 'assistant');
const task = (turn: { body: string }) => text(messages(turn).find(({ role }) => role === 'user')!);

const issueUrl = (number: number) => `https://github.com/thekevinscott/twilightfactory/issues/${number}`;

// #90 and #91 are open, and each has a merged fix PR, so an agent that stops leaves its issue waiting.
// The fake model's first turn runs `sleep 5` and every later one stops.
const start = async (terminal: Parameters<typeof startTf>[0], token: string, config?: string) => {
  const requests = await proxyRequests();
  const cwd = gitRepo();
  if (config !== undefined) { writeFileSync(path.join(cwd, '.twilightfactory.toml'), config); }
  const { term } = await startTf(terminal, {
    fixture: 'issue-agent/auto',
    log: requests.log,
    cwd,
    env: { GH_TOKEN: token, PI_CODING_AGENT_DIR: agentDir(), TF_REFRESH_MS: '200', XDG_CONFIG_HOME: mkdtempSync(path.join(tmpdir(), 'tf-config-')) },
    cols: 120,
    rows: 40,
  });
  await expectTerminal(term.getByText(/#91\s+🟢/)).toBeVisible({ timeout: 15_000 });
  return { term, requests, cwd };
};

test('With [agents] auto on, tf starts an agent on the oldest open issue without a key, and marks its row 🟠', async ({ terminal }) => {
  const { term, requests } = await start(terminal, 'gho_auto_on', '[agents]\nauto = true\nmax_running = 1\n');
  const first = await requests.next(isAgent);
  expect(task(first)).toContain(issueUrl(90));
  await expectTerminal(term.getByText(/#90\s+🟠/)).toBeVisible({ timeout: 15_000 });
}, 45_000);

test('max_running caps the agents at work: the next issue starts only once the first agent stops', async ({ terminal }) => {
  const { requests } = await start(terminal, 'gho_auto_cap', '[agents]\nauto = true\nmax_running = 1\n');
  await requests.next(turn => isAgent(turn) && isSessionStart(turn) && task(turn).includes(issueUrl(91)));
  const turns = agentTurns(requests.log);
  // #90's agent sleeps, then stops, and only then does #91's start.
  expect(turns.map(turn => [isSessionStart(turn), task(turn).includes(issueUrl(90))])).toEqual([
    [true, true],
    [false, true],
    [true, false],
  ]);
}, 60_000);

test('Auto mode is off by default: tf starts no agent on its own', async ({ terminal }) => {
  const { requests } = await start(terminal, 'gho_auto_off');
  const isRuns = ({ url }: { url: string }) => url.includes('/actions/workflows/tests.yml/runs');
  const refreshes = requestLog(requests.log).filter(isRuns).length;
  await vi.waitFor(() => {
    if (requestLog(requests.log).filter(isRuns).length < refreshes + 10) { throw new Error('too few refreshes'); }
  }, { timeout: 10_000 });
  expect(agentTurns(requests.log)).toEqual([]);
}, 45_000);

const reversed = (term: Term, value: string) => {
  const [cell] = term.getByText(value).cells;
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall has no public way to read a cell's reverse-video flag
  return cell !== undefined && term._getCharAt(cell.row, cell.col).reverse;
};

// Two issue rows, then the status row, which is the top stop.
const toStatus = (term: Term) => {
  for (let i = 0; i < 3; i += 1) { term.keyUp(); }
};

test('The status menu turns auto mode on, saves it in .twilightfactory.toml, and keeps the file\'s other lines', async ({ terminal }) => {
  const { term, requests, cwd } = await start(terminal, 'gho_auto_toggle', '# kept\nreview_chunk_size = 500\n');
  toStatus(term);
  await expect.poll(() => reversed(term, 'tests running')).toBe(true);
  term.keyEnter();
  await expectTerminal(term.getByText('auto agents: off')).toBeVisible();
  term.keyDown();
  term.keyDown();
  term.keyEnter();
  const first = await requests.next(isAgent);
  expect(task(first)).toContain(issueUrl(90));
  const saved = readFileSync(path.join(cwd, '.twilightfactory.toml'), 'utf8');
  expect(saved).toContain('# kept\nreview_chunk_size = 500\n');
  expect(saved).toMatch(/\[agents\]\nauto = true\n/);
  toStatus(term);
  await expect.poll(() => reversed(term, 'tests running')).toBe(true);
  term.keyEnter();
  await expectTerminal(term.getByText('auto agents: on')).toBeVisible();
}, 45_000);
