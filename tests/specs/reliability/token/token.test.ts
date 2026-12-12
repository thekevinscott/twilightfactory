/** Where tf gets its GitHub token: `GH_TOKEN`, then gh's login, then its own device sign-in, saved for the next start. */
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect } from 'vitest';
import { expect as expectTerminal } from 'curtaincall';
import { test, type TerminalFactory } from 'curtaincall/vitest';

const tokensSent = (log: string) =>
  requestLog(log)
    .map(request => request.authorization)
    .filter(Boolean);

const newConfig = () => mkdtempSync(path.join(tmpdir(), 'tf-config-'));
const ghLoggedOut = () => mkdtempSync(path.join(tmpdir(), 'tf-gh-'));
const ghLoggedIn = path.resolve('tests/fixtures/token/gh-logged-in');

const start = (terminal: TerminalFactory, { fixture, config = newConfig(), env = {} }: { fixture: string; config?: string; env?: Record<string, string> }) =>
  startTf(terminal, {
    fixture: `token/${fixture}`,
    env: { XDG_CONFIG_HOME: config, GH_CONFIG_DIR: ghLoggedOut(), TF_GITHUB_CLIENT_ID: 'Iv1.fixtureclientid', ...env },
  });

const signedInToken = 'gho_signedin0000000000000000000000000000';

/** An explicit `GH_TOKEN` wins, which is how tf's agents get the bot identity. */
test.skip('It uses the token from GH_TOKEN', async ({ terminal }) => {
  const { term, log } = await start(terminal, { fixture: 'empty-runs', env: { GH_TOKEN: 'gho_fromenv' } });
  await waitForStatus(term, /🔵\s+tests due/);
  expect(tokensSent(log)).toEqual(expect.arrayContaining([expect.stringContaining('gho_fromenv')]));
});

/** With no env token, tf reuses gh's login so a signed-in user needs no extra step. */
test.skip("It uses gh's token when the environment has none", async ({ terminal }) => {
  const { term, log } = await start(terminal, { fixture: 'empty-runs', env: { GH_CONFIG_DIR: ghLoggedIn } });
  await waitForStatus(term, /🔵\s+tests due/);
  expect(tokensSent(log)).toEqual(expect.arrayContaining([expect.stringContaining('gho_fromgh')]));
});

/** With neither, tf shows GitHub's device code and link in the screen instead of failing. */
test.skip('It asks to sign in when there is no token and gh is logged out', async ({ terminal }) => {
  const { term } = await start(terminal, { fixture: 'sign-in-pending' });
  await expectTerminal(term.getByText('WDJB-MJHT')).toBeVisible();
  await expectTerminal(term.getByText('https://github.com/login/device')).toBeVisible();
});

/** The signed-in token is saved under tf's config dir, so the next start uses it without asking again. */
test.skip('It saves the signed-in token and reuses it on the next start', async ({ terminal }) => {
  const config = newConfig();
  const first = await start(terminal, { fixture: 'sign-in', config });
  await waitForStatus(first.term, /🔵\s+tests due/);
  expect(tokensSent(first.log)).toEqual(expect.arrayContaining([expect.stringContaining(signedInToken)]));

  const saved = readdirSync(path.join(config, 'twilightfactory'), { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => readFileSync(path.join(entry.parentPath, entry.name), 'utf8'));
  expect(saved.join('\n')).toContain(signedInToken);

  const second = await start(terminal, { fixture: 'empty-runs', config });
  await waitForStatus(second.term, /🔵\s+tests due/);
  await expectTerminal(second.term.getByText('https://github.com/login/device')).notToBeVisible();
  expect(tokensSent(second.log)).toEqual(expect.arrayContaining([expect.stringContaining(signedInToken)]));
});
