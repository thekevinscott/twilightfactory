import { cpSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, vi } from 'vitest';
import { test } from 'curtaincall/vitest';

const agentDir = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-agent-'));
  cpSync(fileURLToPath(new URL('../../../fixtures/red-fixer/agent', import.meta.url)), dir, { recursive: true });
  return dir;
};

interface Message { role: string; content: string | { type: string; text?: string }[] }
const text = ({ content }: Message) => (typeof content === 'string' ? content : content.map(part => part.text ?? '').join(''));
const messages = ({ body }: { body: string }): Message[] => JSON.parse(body).messages;

const isFixer = ({ url }: { url: string }) => url.startsWith('https://llm.fixture/');
const fixerTurns = (log: string) => requestLog(log).filter(isFixer);
// `next` answers with the first match on record, so wait on the count and then take the second.
const secondTurn = async ({ log, next }: { log: string; next: (match: () => boolean) => Promise<unknown> }) => {
  await next(() => fixerTurns(log).length >= 2);
  return fixerTurns(log)[1]!;
};

// A new fixer is a fresh session (#377, Kevin on B): it sees the task and the follow-up, not the last fixer's replies.
const conversation = (turn: { body: string }) => {
  const history = messages(turn);
  const users = history.filter(({ role }) => role === 'user').map(text);
  return { task: users[0], replies: history.filter(({ role }) => role === 'assistant').map(text), message: users.at(-1) };
};
const firstTask = 'https://github.com/thekevinscott/twilightfactory/actions/runs/7';
const firstReply = 'Filed nothing; this is a fake model.';

// Octokit queues GraphQL reads behind writes at one a second, so a faster refresh backs up tf's own requests.
// The fake model stops on every turn, so each fixer session ends after one request. #40 is open from the second
// read on, as if the fixer filed it, and fix PR #41 on red-7 has a red tests.yml run (9) at its head.
test('When the fix PR\'s tests run goes red, tf starts a new fixer session with that run', async ({ terminal }) => {
  const requests = await proxyRequests();
  await startTf(terminal, {
    fixture: 'red-fixer/fix-run-red',
    log: requests.log,
    env: { GH_TOKEN: 'gho_fix_run_red', PI_CODING_AGENT_DIR: agentDir(), TF_REFRESH_MS: '1000' },
  });
  const { task, replies, message } = conversation(await secondTurn(requests));
  expect(task).toContain(firstTask);
  expect(replies).not.toContain(firstReply);
  expect(message).toContain('https://github.com/thekevinscott/twilightfactory/actions/runs/9');
  expect(message).toContain('#41');
}, 60_000);

// No pull request comes from red-7, so each time a fixer ends, tf starts another.
test('When the fixer ends without a fix PR, tf starts a new fixer session', async ({ terminal }) => {
  const requests = await proxyRequests();
  await startTf(terminal, {
    fixture: 'red-fixer/no-fix-pr',
    log: requests.log,
    env: { GH_TOKEN: 'gho_no_fix_pr', PI_CODING_AGENT_DIR: agentDir(), TF_REFRESH_MS: '1000' },
  });
  const { task, replies, message } = conversation(await secondTurn(requests));
  expect(task).toContain(firstTask);
  expect(replies).not.toContain(firstReply);
  expect(message).toContain('red-7');
}, 60_000);

// The first session and three more all end with the fix run still red; then tf asks Kevin on the issue and stops.
// tf counts the three from its own comments on the issue, which the fixture replays as it posts them (#315).
test('After three new fixers that leave the fix PR red, tf asks Kevin on the red issue and starts no more', async ({ terminal }) => {
  const requests = await proxyRequests();
  await startTf(terminal, {
    fixture: 'red-fixer/fix-run-red',
    log: requests.log,
    env: { GH_TOKEN: 'gho_fix_run_red_cap', PI_CODING_AGENT_DIR: agentDir(), TF_REFRESH_MS: '1000' },
  });
  const isAsk = ({ method, url, body }: { method: string; url: string; body: string }) =>
    method === 'POST' && url.endsWith('/issues/40/comments') && JSON.parse(body).body.includes('<!-- tf:asked -->');
  const comment = await requests.next(isAsk);
  expect(JSON.parse(comment.body).body).toContain('Kevin');
  expect(fixerTurns(requests.log)).toHaveLength(4);
  const isRuns = ({ url }: { url: string }) => url.includes('/actions/workflows/tests.yml/runs');
  const refreshes = requestLog(requests.log).filter(isRuns).length;
  await vi.waitFor(() => {
    if (requestLog(requests.log).filter(isRuns).length < refreshes + 10) { throw new Error('too few refreshes'); }
  }, { timeout: 10_000 });
  expect(fixerTurns(requests.log)).toHaveLength(4);
  expect(requestLog(requests.log).filter(isAsk)).toHaveLength(1);
}, 90_000);
