import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';

const statusLine = (term) => term.getViewableBuffer()[0].join('');

const shows = async (terminal, fixture: string, status: RegExp, env: Record<string, string> = { GH_TOKEN: 'gho_footer' }) =>
  waitForStatus((await startTf(terminal, { fixture, env })).term, status);

test('It has never run', ({ terminal }) => shows(terminal, 'state/tests-due', /🔵\s+tests due/));

test('It shows the halftone band, with the kind of run as a detail, while a run is in progress', ({ terminal }) =>
  shows(terminal, 'state/waiting', /🟢\s+[·•●#\d]{12} · tests running \(plain\)/));

// tf files the issue and starts the fixer at once, so a failed run already reads as fixing.
test('It shows fixing, and never the word red, when the last run failed', async ({ terminal }) => {
  const term = await shows(terminal, 'state/red', /🟠\s+fixing/);
  expect(statusLine(term)).not.toMatch(/\bred\b/);
});

// The issue is open but no fixer works on it, as after tf restarts: tf is broken, so it says so in bold.
test('It shows stuck, loudly, and what it waits on, while main fails with no fixer at work', async ({ terminal }) => {
  const term = await shows(terminal, 'state/red-fixing', /🔴\s+stuck · no fixer on #237 · waiting for tf to start one/);
  const [cell] = term.getByText('stuck').cells;
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall has no public way to read a cell's style
  expect(cell && term._getCharAt(cell.row, cell.col).bold).toBe(true);
  expect(statusLine(term)).not.toMatch(/\bred\b|🟢/);
});

test('It does not show fixing when the last run was cancelled', ({ terminal }) => shows(terminal, 'state/cancelled', /🔵\s+tests due/));

test('It shows fixing when the last run timed out', ({ terminal }) => shows(terminal, 'state/timed-out', /🟠\s+fixing/));

test('It shows a yellow dot while waiting for GitHub sign-in', ({ terminal }) =>
  shows(terminal, 'token/sign-in-pending', /🟡\s+sign in to GitHub/, {
    XDG_CONFIG_HOME: mkdtempSync(path.join(tmpdir(), 'tf-config-')),
    GH_CONFIG_DIR: mkdtempSync(path.join(tmpdir(), 'tf-gh-')),
    TF_GITHUB_CLIENT_ID: 'Iv1.fixtureclientid',
  }));

test("It shows a red dot and the error when GitHub can't be reached", ({ terminal }) => shows(terminal, 'state/unreachable', /🔴\s+error: /));
