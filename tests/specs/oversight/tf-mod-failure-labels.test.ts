/**
 * The mod draws a failure as a fixed label on one line (#835). The process's own text shows only in the error rows
 * under it (#839).
 */
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { claudeVersion, startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

const tfWith = (cli: string) => {
  const pkg = mkdtempSync(path.join(tmpdir(), 'tf-failure-'));
  cpSync(mod, path.join(pkg, 'mod'), { recursive: true });
  mkdirSync(path.join(pkg, 'dist'));
  writeFileSync(path.join(pkg, 'dist/cli.js'), cli);
  return path.join(pkg, 'mod');
};

const STACK = Array.from({ length: 40 }, (_, at) => `    at frame${at} (file:///home/tf/dist/current-state.js:${at}:7)`);

// A crash as Node prints a missing package: its error line, a long stack, then Node's version.
const crashing = `process.stderr.write(${JSON.stringify(
  [
    "Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'main-state-machine' imported from /home/tf/dist/current-state.js",
    ...STACK,
    '',
    'Node.js v24.0.0',
    '',
  ].join('\n'),
)});\nprocess.exit(1);\n`;

// `tf pane` never answers; every other command exits at once.
const hanging = "if (process.argv[2] === 'pane') { setTimeout(() => undefined, 600_000); } else { process.exit(1); }\n";

const rowOf = (term: ReturnType<typeof startClaude>, text: string) => term.getByText(text).cells[0]?.row ?? -1;

const start = async (terminal: Parameters<typeof startClaude>[0], cli: string, extra: Record<string, string> = {}) => {
  const { log } = await proxyRequests();
  const env = { ...proxyEnv('pr-pane/recent', log), GH_TOKEN: 'gho_mod', ...extra };
  const term = startClaude(terminal, { mod: tfWith(cli), env, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  return term;
};

/** A crash prints its error line, a long stack and Node's version; the status row keeps only the label (#835). */
test.skip("It shows a tf crash as 'tf crashed', with its error line only in the error rows", async ({ terminal }) => {
  const term = await start(terminal, crashing);
  await expectTerminal(term.getByText('tf crashed')).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText('ERR_MODULE_NOT_FOUND')).toBeVisible({ timeout: 15_000 });
  expect(rowOf(term, 'ERR_MODULE_NOT_FOUND')).toBeGreaterThan(rowOf(term, 'ERROR'));
  expect(rowOf(term, 'ERROR')).toBeGreaterThan(rowOf(term, 'tf crashed'));
  await expectTerminal(term.getByText('frame')).notToBeVisible();
  await expectTerminal(term.getByText('Node.js v')).notToBeVisible();
});

/** A hung `tf state` is told apart from a crash, so Kevin knows tf is stuck, not broken (#835). */
test.skip("It shows a tf state read that never answers as 'tf timed out', with the abort's message only in the error rows", async ({ terminal }) => {
  const term = await start(terminal, hanging, { TF_STATE_TIMEOUT_MS: '1000' });
  await expectTerminal(term.getByText('tf timed out')).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText('still running')).toBeVisible({ timeout: 15_000 });
  expect(rowOf(term, 'still running')).toBeGreaterThan(rowOf(term, 'ERROR'));
  expect(rowOf(term, 'ERROR')).toBeGreaterThan(rowOf(term, 'tf timed out'));
});
