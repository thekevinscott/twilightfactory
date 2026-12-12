/**
 * The status row's review button is plain, with no meter of unreviewed lines (#1447).
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

// An old reviews/ record with 1500 lines on origin/main past it: what the review meter used to count.
const oldRecordRepo = () => {
  const cwd = gitRepo();
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' }).trim();
  const covered = git('rev-parse', 'HEAD');
  mkdirSync(path.join(cwd, 'reviews'));
  writeFileSync(path.join(cwd, 'reviews/first.md'), `---\ncommit: ${covered}\n---\n`);
  writeFileSync(path.join(cwd, 'added.txt'), Array.from({ length: 1500 }, (_, i) => `line ${i}\n`).join(''));
  git('add', '.');
  git('commit', '-q', '-m', 'unreviewed');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  return cwd;
};

const fg = (term: ReturnType<typeof startClaude>, text: string) => () => {
  const [cell] = term.getByText(text).cells;
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
  return cell === undefined ? undefined : term._getCharAt(cell.row, cell.col).fg;
};

/**
 * tf tracks no reviews, so the button reads only "review", in the row's plain colour (#1447). The repo holds an old
 * reviews/ record with 1500 lines past it, which the old meter would have counted.
 */
test.skip('The status row shows a plain review button with no meter', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const env = { ...proxyEnv('pr-pane/release-due', log), GH_TOKEN: 'gho_mod', COLORTERM: 'truecolor' };
  const term = startClaude(terminal, { mod, env, cols: 160, cwd: oldRecordRepo() });
  await expectTerminal(term.getByText(/tests running \(plain\) +review +release due/)).toBeVisible({ timeout: 15_000 });
  expect(term.getByText(/[▱▰]/).cells).toHaveLength(0);
  expect(term.getByText(/\d+(?:\.\d+)?k lines/).cells).toHaveLength(0);
  await expect.poll(fg(term, 'review')).toBe(fg(term, 'tests running (plain)')());
}, 60_000);
