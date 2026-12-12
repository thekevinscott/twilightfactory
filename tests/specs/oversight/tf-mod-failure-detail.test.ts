/**
 * The latest failure's detail shows in rows of its own at the bottom of the pane, cut to fit, until a read succeeds
 * (#839).
 */
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { claudeVersion, startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));
const realCli = path.join(path.dirname(mod), 'dist/cli.js');

const tfWith = (cli: (pkg: string) => string) => {
  const pkg = mkdtempSync(path.join(tmpdir(), 'tf-failure-detail-'));
  cpSync(mod, path.join(pkg, 'mod'), { recursive: true });
  mkdirSync(path.join(pkg, 'dist'));
  writeFileSync(path.join(pkg, 'dist/cli.js'), cli(pkg));
  return pkg;
};

const STACK = Array.from({ length: 40 }, (_, at) => `    at frame${at} (file:///home/tf/dist/current-state.js:${at}:7)`);

const crashing = `process.stderr.write(${JSON.stringify(
  ["Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'main-state-machine'", ...STACK, '', 'Node.js v24.0.0', ''].join('\n'),
)});\nprocess.exit(1);\n`;

const start = async (terminal: Parameters<typeof startClaude>[0], pkg: string, extra: Record<string, string> = {}) => {
  const { log } = await proxyRequests();
  const env = { ...proxyEnv('pr-pane/recent', log), GH_TOKEN: 'gho_mod', ...extra };
  const term = startClaude(terminal, { mod: path.join(pkg, 'mod'), env, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  return term;
};

const rowOf = (term: Awaited<ReturnType<typeof start>>, text: string) => term.getByText(text).cells[0]?.row ?? -1;

/** The error line says what broke; the stack is noise on a pane this small (#839). */
test.skip("It shows a tf crash's error line under the status row, without its stack", async ({ terminal }) => {
  const term = await start(
    terminal,
    tfWith(() => crashing),
  );
  await expectTerminal(term.getByText('tf crashed')).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText("Cannot find package 'main-state-machine'")).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText('ERROR')).toBeVisible();
  expect(rowOf(term, 'ERROR')).toBeGreaterThan(rowOf(term, 'tf crashed'));
  expect(rowOf(term, 'main-state-machine')).toBeGreaterThanOrEqual(rowOf(term, 'ERROR'));
  await expectTerminal(term.getByText('frame')).notToBeVisible();
  await expectTerminal(term.getByText('Node.js v')).notToBeVisible();
});

/** A long message must not push the issue list off the pane (#839). */
test.skip("It cuts a long failure's detail to its rows", async ({ terminal }) => {
  const long = `Error: ${'x'.repeat(2000)} TAIL_OF_THE_ERROR`;
  const term = await start(
    terminal,
    tfWith(() => `process.stderr.write(${JSON.stringify(long)});\nprocess.exit(1);\n`),
  );
  await expectTerminal(term.getByText('tf crashed')).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText('ERROR')).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText('TAIL_OF_THE_ERROR')).notToBeVisible();
});

/** Once tf reads again the error is over, so its rows go and the issues come back (#839). */
test.skip("It clears a failure's detail once tf's state reads again", async ({ terminal }) => {
  const pkg = tfWith(
    dir =>
      `import { existsSync } from 'node:fs';\nif (process.argv[2] === 'pane' && existsSync(${JSON.stringify(path.join(dir, 'broken'))})) { throw new Error('boom mid-rebuild'); }\nimport(${JSON.stringify(realCli)});\n`,
  );
  writeFileSync(path.join(pkg, 'broken'), '');
  const term = await start(terminal, pkg, { TF_REFRESH_MS: '500' });
  await expectTerminal(term.getByText('boom mid-rebuild')).toBeVisible({ timeout: 15_000 });
  rmSync(path.join(pkg, 'broken'));
  await expectTerminal(term.getByText(/#\d+ /)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText('boom mid-rebuild')).notToBeVisible();
  await expectTerminal(term.getByText('ERROR')).notToBeVisible();
});
