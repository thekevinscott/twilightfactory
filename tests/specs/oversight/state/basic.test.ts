/**
 * The status line tf draws for main: a coloured dot and a word for each state. Kevin reads tf's state from this line, so each state needs its own look.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TerminalFactory } from 'curtaincall/vitest';
import { expect } from 'vitest';
import type { Terminal } from 'curtaincall';

const statusLine = (term: Terminal) => term.getViewableBuffer()[0].join('');

const shows = async (terminal: TerminalFactory, fixture: string, status: RegExp, env: Record<string, string> = { GH_TOKEN: 'gho_footer' }) =>
  waitForStatus((await startTf(terminal, { fixture, env })).term, status);

/** A repository with tests due and no run yet shows a blue dot and "tests due". */
test.skip('It has never run', ({ terminal }) => shows(terminal, 'state/tests-due', /🔵\s+tests due/));

/** A run in progress is green, with its kind in brackets, so a reader can tell a plain run from others. */
test.skip('It shows the green dot, with the kind of run as a detail, while a run is in progress', ({ terminal }) =>
  shows(terminal, 'state/waiting', /🟢\s+tests running \(plain\)/));

/** No issue for the failing main is open yet, so nothing is fixing it (#1576). The line says "failing", never "red". */
test.skip('It shows failing, and never the word red, when the last run failed and no issue is open', async ({ terminal }) => {
  const term = await shows(terminal, 'state/red', /🔴\s+failing/);
  expect(statusLine(term)).not.toMatch(/\bred\b/);
});

/** No fixer of tf's own works on #237, as after tf restarts, but fix PR #238 is open with its tests running. The line shows "fixing #237", not stuck or green. */
test.skip('It shows fixing and names the issue while the fix PR is open and no fixer is at work', async ({ terminal }) => {
  const term = await shows(terminal, 'state/red-fixing', /🟠\s+fixing #237/);
  expect(statusLine(term)).not.toMatch(/\bred\b|🟢|stuck/);
});

/** A cancelled run is not a failure, so main shows tests due again. */
test.skip('It does not show fixing when the last run was cancelled', ({ terminal }) => shows(terminal, 'state/cancelled', /🔵\s+tests due/));

/** A timed-out run counts as a failure. */
test.skip('It shows failing when the last run timed out and no issue is open', ({ terminal }) => shows(terminal, 'state/timed-out', /🔴\s+failing/));

/** With no token and a device-flow sign-in pending, the line asks Kevin to sign in. */
test.skip('It shows a yellow dot while waiting for GitHub sign-in', ({ terminal }) =>
  shows(terminal, 'token/sign-in-pending', /🟡\s+sign in to GitHub/, {
    XDG_CONFIG_HOME: mkdtempSync(path.join(tmpdir(), 'tf-config-')),
    GH_CONFIG_DIR: mkdtempSync(path.join(tmpdir(), 'tf-gh-')),
    TF_GITHUB_CLIENT_ID: 'Iv1.fixtureclientid',
  }));

/** An unreachable GitHub shows the error itself, so it can't be mistaken for a failing main. */
test.skip("It shows a red dot and the error when GitHub can't be reached", ({ terminal }) => shows(terminal, 'state/unreachable', /🔴\s+error: /));
