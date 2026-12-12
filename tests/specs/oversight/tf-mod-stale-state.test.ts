/**
 * tf's loop may answer with an earlier snapshot. One built minutes ago says so, with its age, so a stuck loop doesn't
 * look healthy (#1238).
 */
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { claudeVersion, startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

// `tf pane` prints a snapshot built `ageMs` ago; every other command exits at once.
const tfBuilt = (ageMs: number) => {
  const pkg = mkdtempSync(path.join(tmpdir(), 'tf-stale-'));
  cpSync(mod, path.join(pkg, 'mod'), { recursive: true });
  mkdirSync(path.join(pkg, 'dist'));
  const snapshot = `JSON.stringify({ state: { main: { state: 'GO' }, issues: [], builtAt: new Date(Date.now() - ${ageMs}).toISOString() } })`;
  writeFileSync(path.join(pkg, 'dist/cli.js'), `if (process.argv[2] === 'pane') { process.stdout.write(${snapshot}); } else { process.exit(1); }\n`);
  return path.join(pkg, 'mod');
};

const start = async (terminal: Parameters<typeof startClaude>[0], ageMs: number) => {
  const { log } = await proxyRequests();
  const env = { ...proxyEnv('pr-pane/recent', log), GH_TOKEN: 'gho_mod' };
  const term = startClaude(terminal, { mod: tfBuilt(ageMs), env, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  return term;
};

/** A snapshot ten minutes old shows `stale: 10m old` on the status row. */
test.skip("It says tf's state is stale, with its age, when the loop's snapshot was built minutes ago", async ({ terminal }) => {
  const term = await start(terminal, 10 * 60_000);
  await expectTerminal(term.getByText('stale: 10m old')).toBeVisible({ timeout: 15_000 });
});

/** A fresh snapshot shows its state as usual, so the stale label stays a real warning. */
test.skip("It doesn't call a snapshot built just now stale", async ({ terminal }) => {
  const term = await start(terminal, 0);
  await expectTerminal(term.getByText('tests due')).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText('stale')).notToBeVisible();
});
