/**
 * The release button at the right end of the status row, lit when main has code changes since the last release, and
 * the confirm that cuts it (#184).
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, vi } from 'vitest';
import { expect as expectTerminal } from 'curtaincall';
import { test, type TerminalFactory } from 'curtaincall/vitest';

type Term = Awaited<ReturnType<typeof startTf>>['term'];

const COLS = 120;
// In every fixture, main's head (c…) is still being tested, the run before it (b…) is the last completed one, and the latest release is v2026.11.01-aaaaaaa.
const HEAD = 'c'.repeat(40);

const isRelease = ({ method, url }: { method: string; url: string }) => method === 'POST' && url.endsWith('/releases');

const cellAt = (term: Term, text: string | RegExp) => {
  const [cell] = term.getByText(text).cells;
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall has no public way to read a cell's style
  return cell === undefined ? undefined : { ...cell, ...term._getCharAt(cell.row, cell.col) };
};

const pane = async (terminal: TerminalFactory, fixture: string) => {
  const requests = await proxyRequests();
  const { term } = await startTf(terminal, {
    fixture: `pr-pane/${fixture}`,
    log: requests.log,
    env: { GH_TOKEN: 'gho_pane', XDG_CONFIG_HOME: mkdtempSync(path.join(tmpdir(), 'tf-config-')) },
    cols: COLS,
    rows: 40,
  });
  await expectTerminal(term.getByText(/#91\s+●/)).toBeVisible();
  await waitForStatus(term, /🟢\s+tests running \(plain\)/);
  return { term, requests };
};

// The footer shows the worktree path, so the button is only ever looked for on the status row or by its due label.
// Up takes the pane at the issue, Up again reaches the status row, Right moves to the button at its end.
const toRelease = async (term: Term) => {
  await expectTerminal(term.getByText(/release/)).toBeVisible();
  term.keyUp();
  term.keyUp();
  term.keyRight();
  await vi.waitFor(() => {
    if (!cellAt(term, 'release due')?.reverse) {
      throw new Error('the release button is not highlighted');
    }
  });
};

/** A due release shows bold at the far right of the status row, so Kevin can spot it without looking for it. */
test.skip('A green main with code changes since the last release lights the release button at the right of the status row', async ({ terminal }) => {
  const { term } = await pane(terminal, 'release-due');
  await expectTerminal(term.getByText('release due')).toBeVisible();
  await expectTerminal(term.getByText('tests running')).toBeVisible();
  const cell = cellAt(term, 'release due');
  expect(cell?.row).toBe(cellAt(term, 'tests running')?.row);
  expect(cell?.col).toBeGreaterThan(COLS - 'release due'.length - 4);
  expect(cell?.bold).toBe(true);
});

/** Changes that don't reach users don't call for a release, so the button stays plain. */
test.skip('Only tests, docs, markdown and workflow changes since the last release leave the button quiet', async ({ terminal }) => {
  const { term } = await pane(terminal, 'release-docs-only');
  await expectTerminal(term.getByText(/tests running \(plain\)\s+release(?! due)/)).toBeVisible();
  await expectTerminal(term.getByText('release due')).notToBeVisible();
});

/** A release is never offered on top of failing tests. */
test.skip('A red last completed run leaves the button quiet', async ({ terminal }) => {
  const { term } = await pane(terminal, 'release-red');
  await expectTerminal(term.getByText(/tests running \(plain\)\s+release(?! due)/)).toBeVisible();
  await expectTerminal(term.getByText('release due')).notToBeVisible();
});

/** Kevin sees what he is about to ship before he confirms, and Esc cuts nothing. */
test.skip("Enter on the button shows main's head and the commits since the last release, and Esc cancels", async ({ terminal }) => {
  const { term, requests } = await pane(terminal, 'release-due');
  await expectTerminal(term.getByText('release due')).toBeVisible();
  await toRelease(term);
  term.keyEnter();
  await expectTerminal(term.getByText(HEAD.slice(0, 7))).toBeVisible();
  await expectTerminal(term.getByText('3 commits since v2026.11.01-aaaaaaa')).toBeVisible();
  term.keyEscape();
  await expectTerminal(term.getByText('3 commits since v2026.11.01-aaaaaaa')).notToBeVisible();
  expect(requestLog(requests.log).filter(isRelease)).toEqual([]);
});

/** Main only moves on a passing train, so its head is the release (#1810). The tag ends in the head's short sha. */
test.skip("Confirming cuts a GitHub Release at main's head", async ({ terminal }) => {
  const { term, requests } = await pane(terminal, 'release-due');
  await expectTerminal(term.getByText('release due')).toBeVisible();
  await toRelease(term);
  term.keyEnter();
  await expectTerminal(term.getByText('3 commits since v2026.11.01-aaaaaaa')).toBeVisible();
  term.keyEnter();
  const release = JSON.parse((await requests.next(isRelease)).body);
  expect(release.target_commitish).toBe(HEAD);
  expect(release.tag_name).toMatch(/^v\d{4}\.\d{2}\.\d{2}-ccccccc$/);
  await expectTerminal(term.getByText(/tf: released v\d{4}\.\d{2}\.\d{2}-ccccccc/)).toBeVisible();
});
