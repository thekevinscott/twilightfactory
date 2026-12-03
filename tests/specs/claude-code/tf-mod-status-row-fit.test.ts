import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { startClaude } from '../../claude-code.ts';

const COLS = 160;

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

// origin/main has 1500 lines past the commit a review record covers: over the review bar's 1000.
const overReviewed = (config?: string) => {
  const cwd = gitRepo();
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' }).trim();
  const covered = git('rev-parse', 'HEAD');
  mkdirSync(path.join(cwd, 'reviews'));
  writeFileSync(path.join(cwd, 'reviews/first.md'), `---\ncommit: ${covered}\n---\n`);
  writeFileSync(path.join(cwd, 'added.txt'), Array.from({ length: 1500 }, (_, i) => `line ${i}\n`).join(''));
  git('add', '.');
  git('commit', '-q', '-m', 'unreviewed');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  if (config !== undefined) { writeFileSync(path.join(cwd, '.twilightfactory.toml'), config); }
  mkdirSync(path.join(cwd, '.claude'));
  writeFileSync(path.join(cwd, '.claude/settings.local.json'), JSON.stringify({ permissions: { defaultMode: 'default' } }));
  return cwd;
};

const start = async (terminal: Parameters<typeof startClaude>[0], config?: string) => {
  const { log } = await proxyRequests();
  const term = startClaude(terminal, { mod, env: { ...proxyEnv('tf-mod/many-agents', log), GH_TOKEN: 'gho_mod' }, cols: COLS, cwd: overReviewed(config) });
  await expectTerminal(term.getByText('tests running (plain)')).toBeVisible({ timeout: 15_000 });
  return term;
};

// The whole text of the row a match sits on.
const rowOf = (term: ReturnType<typeof startClaude>, text: RegExp) => {
  const [cell] = term.getByText(text).cells;
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell.
  return Array.from({ length: COLS }, (_, col) => term._getCharAt(cell?.row ?? 0, col).data).join('');
};

test('Past its maximum the review button says how many lines are unreviewed, on the status row beside release', async ({ terminal }) => {
  const term = await start(terminal);
  await expectTerminal(term.getByText(/tests running \(plain\) +review ▰▰▰▰ 1\.5k lines +release\b/)).toBeVisible({ timeout: 15_000 });
});

// A config warning lengthens the state of main to 130 cells: room for the bare bar beside release, not for its line count.
test('When the row is too narrow for the line count, the review button drops it and still fits beside release', async ({ terminal }) => {
  const term = await start(terminal, `unknown_${'x'.repeat(58)} = 1\n`);
  const row = /tests running \(plain\) · ⚠ .*unknown_x+ +review ▰▰▰▰ +release\b/;
  await expectTerminal(term.getByText(row)).toBeVisible({ timeout: 15_000 });
  expect(rowOf(term, row)).not.toMatch(/lines/);
});
