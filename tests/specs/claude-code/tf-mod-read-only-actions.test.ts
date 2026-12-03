import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect, vi } from 'vitest';
import { isGithubWrite, startReadOnly } from '../../claude-code.ts';

// What Kevin starts by hand from the pane or a command; a session that isn't the active one says so and writes nothing (#625).

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

// The fixed label for a refused write, not tf's own words (#835).
const REFUSED = 'read-only: another session is active';

// The focus ring draws its row in reverse video.
const holdsFocus = (term: Awaited<ReturnType<typeof startReadOnly>>['term'], text: string) => () => {
  const { cells } = term.getByText(text);
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
  return cells.length > 0 && cells.every(({ row, col }) => term._getCharAt(row, col).reverse);
};

const openIssue = async (term: Awaited<ReturnType<typeof startReadOnly>>['term'], row: string) => {
  term.write('\x18');
  term.write('\t');
  await vi.waitFor(() => {
    if (!holdsFocus(term, row)()) { throw new Error(`${row} does not hold the focus`); }
  });
  term.write('\r');
};

const toModel = (log: string, text: string) => requestLog(log).filter(({ url, body }) => url.includes('/v1/messages') && body.includes(text));

test("A read-only session starts no agent from the issue's start agent button", async ({ terminal }) => {
  const { term, log, cwd } = await startReadOnly(terminal, { mod, fixture: 'claude-code/issue-view' });
  await openIssue(term, '#91 Open and in review');
  await expectTerminal(term.getByText('start agent')).toBeVisible({ timeout: 15_000 });
  term.write('a');
  await expectTerminal(term.getByText(`tf: no agent on #91: ${REFUSED}`)).toBeVisible({ timeout: 15_000 });
  expect(existsSync(path.join(cwd, '.worktrees/issue-91'))).toBe(false);
  expect(toModel(log, 'Work on issue #91')).toEqual([]);
}, 60_000);

test('A read-only session starts no flake auditor from /flakes', async ({ terminal }) => {
  const { term, log } = await startReadOnly(terminal, { mod, fixture: 'pr-pane/recent' });
  term.submit('/flakes');
  await expectTerminal(term.getByText(`tf: couldn't start the flake auditor: ${REFUSED}`)).toBeVisible({ timeout: 15_000 });
  expect(toModel(log, 'You audit this repository')).toEqual([]);
}, 60_000);

// The pr-pane/approval fixture (#519): issue #55 has two drafts waiting on Kevin's approval, #61 first.
const answer = async (terminal: Parameters<typeof startReadOnly>[0], key: string) => {
  const { term, log } = await startReadOnly(terminal, { mod, fixture: 'pr-pane/approval' });
  await openIssue(term, '#55 A red run');
  await expectTerminal(term.getByText(/Needs you: approve or reject PR #61\b/)).toBeVisible({ timeout: 15_000 });
  term.write(key);
  await expectTerminal(term.getByText(/(?:Approve|Reject) PR #61\?/)).toBeVisible();
  term.write(key);
  await expectTerminal(term.getByText(`PR #61: ${REFUSED}`)).toBeVisible({ timeout: 15_000 });
  return log;
};

test('A read-only session does not mark a draft ready when Kevin approves it', async ({ terminal }) => {
  const log = await answer(terminal, 'y');
  expect(requestLog(log).filter(isGithubWrite)).toEqual([]);
}, 60_000);

test('A read-only session neither comments on nor closes a draft when Kevin rejects it', async ({ terminal }) => {
  const log = await answer(terminal, 'n');
  expect(requestLog(log).filter(isGithubWrite)).toEqual([]);
}, 60_000);
