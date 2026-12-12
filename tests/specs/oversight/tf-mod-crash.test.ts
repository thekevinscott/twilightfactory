/** How the pane shows a tf that crashes on load (#694). */
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { claudeVersion, startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

// tf's mod next to a build that crashes on load, as a half-written dist/ does while the checkout is rebuilt (#694).
// Node ends the crash's stderr with its own version.
const crashingTf = () => {
  const pkg = mkdtempSync(path.join(tmpdir(), 'tf-crash-'));
  cpSync(mod, path.join(pkg, 'mod'), { recursive: true });
  mkdirSync(path.join(pkg, 'dist'));
  writeFileSync(path.join(pkg, 'dist/cli.js'), "require('./missing.js');\n");
  return path.join(pkg, 'mod');
};

/**
 * The status row keeps a short fixed label and the error goes to its own rows below; Node's version line is noise to
 * Kevin (#694).
 */
test.skip("It shows a tf crash in the status row as 'tf crashed', its error only in the error rows, and not Node's version", async ({ terminal }) => {
  const { log } = await proxyRequests();
  const env = { ...proxyEnv('pr-pane/recent', log), GH_TOKEN: 'gho_mod' };
  const term = startClaude(terminal, { mod: crashingTf(), env, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText('tf crashed')).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText('missing.js')).toBeVisible({ timeout: 15_000 });
  const rowOf = (text: string) => term.getByText(text).cells[0]?.row ?? -1;
  expect(rowOf('missing.js')).toBeGreaterThan(rowOf('tf crashed'));
  await expectTerminal(term.getByText('Node.js v')).notToBeVisible();
  await expectTerminal(term.getByText('tf tf')).notToBeVisible();
});
