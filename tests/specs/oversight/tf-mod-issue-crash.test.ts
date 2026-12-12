/** How the issue view shows a tf crash (#704). */
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { claudeVersion, startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));
const realCli = path.join(path.dirname(mod), 'dist/cli.js');

// tf's mod next to a build whose `tf issue` crashes, with Node's version as its last stderr line (#704).
const tfCrashingOnIssue = () => {
  const pkg = mkdtempSync(path.join(tmpdir(), 'tf-issue-crash-'));
  cpSync(mod, path.join(pkg, 'mod'), { recursive: true });
  mkdirSync(path.join(pkg, 'dist'));
  writeFileSync(path.join(pkg, 'dist/cli.js'), `if (process.argv[2] === 'issue') { throw new Error('boom on issue'); }\nimport(${JSON.stringify(realCli)});\n`);
  return path.join(pkg, 'mod');
};

// The focus ring draws its row in reverse video.
const holdsFocus = (term: ReturnType<typeof startClaude>, text: string) => () => {
  const { cells } = term.getByText(text);
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
  return cells.length > 0 && cells.every(({ row, col }) => term._getCharAt(row, col).reverse);
};

/** The view keeps a fixed label; the raw error and Node's version line are noise in its place (#704). */
test.skip("It shows a tf crash in the issue view as 'tf crashed', not its error or Node's version", async ({ terminal }) => {
  const { log } = await proxyRequests();
  const env = { ...proxyEnv('claude-code/issue-view', log), GH_TOKEN: 'gho_mod' };
  const term = startClaude(terminal, { mod: tfCrashingOnIssue(), env, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/#91 /)).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await expect.poll(holdsFocus(term, '#91 Open and in review')).toBe(true);
  term.write('\r');
  await expectTerminal(term.getByText('tf crashed')).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText('boom on issue')).notToBeVisible();
  await expectTerminal(term.getByText('Node.js v')).notToBeVisible();
});
