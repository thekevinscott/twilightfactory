/**
 * The pane picks the loop back up as soon as it answers again. It used to keep its failed read until the next minute's
 * refresh (#1309).
 */
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));
const realCli = path.join(path.dirname(mod), 'dist/cli.js');

// A tf whose `tf pane` answers as the loop's does while `down` exists: the loop is gone.
const tfWithLoop = () => {
  const pkg = mkdtempSync(path.join(tmpdir(), 'tf-loop-returns-'));
  cpSync(mod, path.join(pkg, 'mod'), { recursive: true });
  mkdirSync(path.join(pkg, 'dist'));
  const down = path.join(pkg, 'down');
  writeFileSync(down, '');
  writeFileSync(
    path.join(pkg, 'dist/cli.js'),
    `import { existsSync } from 'node:fs';\nif (process.argv[2] === 'pane' && existsSync(${JSON.stringify(down)})) { throw new Error("tf's loop did not answer: start it with \`tf run\`"); }\nimport(${JSON.stringify(realCli)});\n`,
  );
  return { pkg, back: () => rmSync(down) };
};

/**
 * Starts with a `tf state` that fails, so the pane shows tf crashed, then lets it answer. The issue list must return
 * within seconds (#1309).
 */
test.skip("It picks tf's loop back up within seconds of it answering, not at the next minute's refresh", async ({ terminal }) => {
  const { log } = await proxyRequests();
  const { pkg, back } = tfWithLoop();
  const env = { ...proxyEnv('pr-pane/recent', log), GH_TOKEN: 'gho_mod' };
  const term = startClaude(terminal, { mod: path.join(pkg, 'mod'), env, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText('tf crashed')).toBeVisible({ timeout: 15_000 });
  back();
  await expectTerminal(term.getByText(/#\d+ /)).toBeVisible({ timeout: 20_000 });
  await expectTerminal(term.getByText('tf crashed')).notToBeVisible();
  await expectTerminal(term.getByText('did not answer')).notToBeVisible();
}, 60_000);
