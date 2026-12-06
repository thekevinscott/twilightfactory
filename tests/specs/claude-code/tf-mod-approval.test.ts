import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect, vi } from 'vitest';
import { claudeVersion, startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

const start = async (terminal: Parameters<typeof startClaude>[0], cols: number, fixture: string) => {
  const { log } = await proxyRequests();
  const env = { ...proxyEnv(fixture, log), GH_TOKEN: 'gho_mod' };
  const term = startClaude(terminal, { mod, env, cols, cwd: gitRepo() });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  return { term, log };
};

// The focus ring draws its row in reverse video.
const holdsFocus = (term: ReturnType<typeof startClaude>, text: string) => () => {
  const { cells } = term.getByText(text);
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
  return cells.length > 0 && cells.every(({ row, col }) => term._getCharAt(row, col).reverse);
};

// The pr-pane/approval fixture (#519): issue #55 has two drafts waiting on Kevin's approval, #61 (one file, +8 −2) and #62.
const openApproval = async (terminal: Parameters<typeof startClaude>[0]) => {
  const { term, log } = await start(terminal, 160, 'pr-pane/approval');
  await expectTerminal(term.getByText(/#55 /)).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await vi.waitFor(() => {
    if (!holdsFocus(term, '#55 A red run')()) { throw new Error('#55 does not hold the focus'); }
  });
  term.write('\r');
  // The approval lives on the PR tab (#967).
  await expectTerminal(term.getByText(/PR #6[12]\b/)).toBeVisible({ timeout: 15_000 });
  term.write('2');
  await expectTerminal(term.getByText('https://github.com/thekevinscott/twilightfactory/pull/61')).toBeVisible({ timeout: 15_000 });
  return { term, log };
};

const writes = (log: string, method: string, part: string) =>
  requestLog(log).filter(request => request.method === method && (request.url.includes(part) || request.body.includes(part)));

// The Diff tab lists the changed files, so the PR tab leaves them out (#1093).
test('It shows the draft an issue waits on Kevin to approve: its summary, not its files', async ({ terminal }) => {
  const { term } = await openApproval(terminal);
  await expectTerminal(term.getByText('Before: main red, no red issue, file a red issue.')).toBeVisible();
  await expectTerminal(term.getByText(/packages\/state-machine\/state\.ts/)).notToBeVisible();
  await expectTerminal(term.getByText(/PR #62\b/)).toBeVisible();
  await expectTerminal(term.getByText(/PR #63\b/)).notToBeVisible();
});

// Kevin never answers a draft from the pane (#1100).
test('It offers no approve or reject: y and n neither ask nor write to the draft', async ({ terminal }) => {
  const { term, log } = await openApproval(terminal);
  await expectTerminal(term.getByText('Approve')).notToBeVisible();
  await expectTerminal(term.getByText('Reject')).notToBeVisible();
  for (const key of ['y', 'y', 'n', 'n']) { term.write(key); }
  await expectTerminal(term.getByText(/(?:Approve|Reject) PR #61\?/)).notToBeVisible();
  expect(writes(log, 'POST', 'ReadyForReview')).toEqual([]);
  expect(writes(log, 'POST', '/issues/61/comments')).toEqual([]);
  expect(writes(log, 'PATCH', '/pulls/61')).toEqual([]);
});
