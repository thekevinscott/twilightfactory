import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';

const statusLine = (term) => term.getViewableBuffer()[0].join('');

const shows = async (terminal, fixture: string, status: RegExp, env: Record<string, string> = { GH_TOKEN: 'gho_footer' }) =>
  waitForStatus((await startTf(terminal, { fixture, env })).term, status);

test('It has never run', ({ terminal }) => shows(terminal, 'state/tests-due', /🔵\s+tests due/));

test('It shows the green dot, with the kind of run as a detail, while a run is in progress', ({ terminal }) =>
  shows(terminal, 'state/waiting', /🟢\s+tests running \(plain\)/));

// #1576: no failing-main issue is open yet, so nothing is fixing main.
test('It shows failing, and never the word red, when the last run failed and no issue is open', async ({ terminal }) => {
  const term = await shows(terminal, 'state/red', /🔴\s+failing/);
  expect(statusLine(term)).not.toMatch(/\bred\b/);
});

// No fixer of tf's own works on #237, as after tf restarts, but fix PR #238 is open with its tests running.
test('It shows fixing and names the issue while the fix PR is open and no fixer is at work', async ({ terminal }) => {
  const term = await shows(terminal, 'state/red-fixing', /🟠\s+fixing #237/);
  expect(statusLine(term)).not.toMatch(/\bred\b|🟢|stuck/);
});

test('It does not show fixing when the last run was cancelled', ({ terminal }) => shows(terminal, 'state/cancelled', /🔵\s+tests due/));

test('It shows failing when the last run timed out and no issue is open', ({ terminal }) => shows(terminal, 'state/timed-out', /🔴\s+failing/));

test('It shows a yellow dot while waiting for GitHub sign-in', ({ terminal }) =>
  shows(terminal, 'token/sign-in-pending', /🟡\s+sign in to GitHub/, {
    XDG_CONFIG_HOME: mkdtempSync(path.join(tmpdir(), 'tf-config-')),
    GH_CONFIG_DIR: mkdtempSync(path.join(tmpdir(), 'tf-gh-')),
    TF_GITHUB_CLIENT_ID: 'Iv1.fixtureclientid',
  }));

test("It shows a red dot and the error when GitHub can't be reached", ({ terminal }) => shows(terminal, 'state/unreachable', /🔴\s+error: /));
