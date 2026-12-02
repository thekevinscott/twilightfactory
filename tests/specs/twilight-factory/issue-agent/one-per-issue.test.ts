import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, writeFileSync } from 'node:fs';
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

const isAgent = ({ url }: { url: string }) => url.startsWith('https://llm.fixture/');
const agentTurns = (log: string) => requestLog(log).filter(isAgent);
const isRuns = ({ url }: { url: string }) => url.includes('/actions/workflows/tests.yml/runs');

const highlighted = (term: Term, number: string) => {
  const [cell] = term.getByText(number).cells;
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall has no public way to read a cell's reverse-video flag
  return cell !== undefined && term._getCharAt(cell.row, cell.col).reverse;
};

const start = async (terminal: Parameters<typeof startTf>[0], fixture: string, token: string, setUp: (cwd: string) => void = () => undefined) => {
  const requests = await proxyRequests();
  const cwd = gitRepo();
  setUp(cwd);
  const { term } = await startTf(terminal, {
    fixture,
    log: requests.log,
    cwd,
    env: { GH_TOKEN: token, PI_CODING_AGENT_DIR: agentDir(), TF_REFRESH_MS: '200', XDG_CONFIG_HOME: mkdtempSync(path.join(tmpdir(), 'tf-config-')) },
    cols: 120,
    rows: 40,
  });
  return { term, requests, cwd };
};

const refreshes = async (log: string, count: number) => {
  const before = requestLog(log).filter(isRuns).length;
  await vi.waitFor(() => {
    if (requestLog(log).filter(isRuns).length < before + count) { throw new Error('too few refreshes'); }
  }, { timeout: 15_000 });
};

// #91's open PR #95 closes it, from a branch that is not issue-91.
test('a on an issue that an open pull request already fixes starts no agent and makes no worktree', async ({ terminal }) => {
  const { term, requests, cwd } = await start(terminal, 'issue-agent/fixed', 'gho_one_per_issue_open');
  await expectTerminal(term.getByText(/#91\s+○/)).toBeVisible({ timeout: 15_000 });
  term.keyUp();
  await vi.waitFor(() => {
    if (!highlighted(term, '#91')) { throw new Error('#91 is not selected'); }
  });
  term.write('a');
  await refreshes(requests.log, 10);
  expect(agentTurns(requests.log)).toEqual([]);
  expect(existsSync(path.join(cwd, '.worktrees', 'issue-91'))).toBe(false);
}, 45_000);

// #90's PR #96 has merged, but GitHub has not closed #90 yet; #91's PR #95 is open.
test('Auto mode starts no agent on an issue with an open or merged fix pull request', async ({ terminal }) => {
  const { term, requests, cwd } = await start(terminal, 'issue-agent/fixed', 'gho_one_per_issue_auto', dir =>
    writeFileSync(path.join(dir, '.twilightfactory.toml'), '[agents]\nauto = true\nmax_running = 3\n'));
  await expectTerminal(term.getByText(/#91\s+○/)).toBeVisible({ timeout: 15_000 });
  await refreshes(requests.log, 10);
  expect(agentTurns(requests.log)).toEqual([]);
  expect(existsSync(path.join(cwd, '.worktrees', 'issue-90'))).toBe(false);
  expect(existsSync(path.join(cwd, '.worktrees', 'issue-91'))).toBe(false);
}, 45_000);

const closes = (number: number) => ({ method, url, body }: { method: string; url: string; body: string }) =>
  method === 'PATCH' && url.endsWith(`/pulls/${number}`) && JSON.parse(body).state === 'closed';

// Open PRs #95 and #97 both close #91, and so does draft #93.
test('When two open pull requests fix an issue with an agent, tf closes the older one and says which it keeps', async ({ terminal }) => {
  const { requests } = await start(terminal, 'issue-agent/duplicate', 'gho_one_per_issue_duplicate', cwd =>
    execFileSync('git', ['worktree', 'add', '-q', '.worktrees/issue-91', '-b', 'issue-91', 'origin/main'], { cwd }));
  await requests.next(closes(95));
  const comment = requestLog(requests.log).find(({ method, url }) => method === 'POST' && url.endsWith('/issues/95/comments'));
  expect(JSON.parse(comment?.body ?? '{}').body).toContain('#97');
  await refreshes(requests.log, 5);
  expect(requestLog(requests.log).filter(request => closes(97)(request) || closes(93)(request))).toEqual([]);
}, 45_000);
