import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';

const shows = async (terminal, fixture: string, status: RegExp, env: Record<string, string> = { GH_TOKEN: 'gho_footer' }) =>
  waitForStatus((await startTf(terminal, { fixture, env })).term, status);

test('It has never run', ({ terminal }) => shows(terminal, 'state/tests-due', /🔵\s+tests due/));

test('It shows a yellow dot and the kind of run while a run is in progress', ({ terminal }) =>
  shows(terminal, 'state/waiting', /🟡\s+tests running \(plain\)/));

test('It shows a red dot when the last run failed', ({ terminal }) => shows(terminal, 'state/red', /🔴\s+red/));

test('It stays red and names the open red issue while the fix is under way', async ({ terminal }) => {
  const term = await shows(terminal, 'state/red-fixing', /🔴\s+red · #237/);
  await expectTerminal(term.getByText(/🟢\s+flowing/)).notToBeVisible();
});

test('It is not red when the last run was cancelled', ({ terminal }) => shows(terminal, 'state/cancelled', /🔵\s+tests due/));

test('It shows a red dot when the last run timed out', ({ terminal }) => shows(terminal, 'state/timed-out', /🔴\s+red/));

test('It shows a yellow dot while waiting for GitHub sign-in', ({ terminal }) =>
  shows(terminal, 'token/sign-in-pending', /🟡\s+sign in to GitHub/, {
    XDG_CONFIG_HOME: mkdtempSync(path.join(tmpdir(), 'tf-config-')),
    GH_CONFIG_DIR: mkdtempSync(path.join(tmpdir(), 'tf-gh-')),
    TF_GITHUB_CLIENT_ID: 'Iv1.fixtureclientid',
  }));

test("It shows a red dot and the error when GitHub can't be reached", ({ terminal }) => shows(terminal, 'state/unreachable', /🔴\s+error: /));
