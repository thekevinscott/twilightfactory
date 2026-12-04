import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { claudeVersion, startClaude } from '../../claude-code.ts';
import { repo } from '../twilight-factory/review/review-repos.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

const ringed = (term: ReturnType<typeof startClaude>) => () =>
  Array.from({ length: 40 }, (_, row) =>
    // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
    Array.from({ length: 160 }, (__, col) => term._getCharAt(row, col)).filter(cell => cell.reverse).map(cell => cell.data).join(''),
  );

test('m in the review asks to mark main reviewed as of the commit the review opened on, not one merged since', async ({ terminal }) => {
  const { dir, head } = repo();
  const { log } = await proxyRequests();
  const env = { ...proxyEnv('pr-pane/recent', log), GH_TOKEN: 'gho_mod' };
  const term = startClaude(terminal, { mod, env, cols: 160, cwd: dir });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/review [▱▰]+ \d+\/\d+/)).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await expect.poll(ringed(term)).toContainEqual(expect.stringMatching(/#91 /));
  term.write('\x1b[A');
  await expect.poll(ringed(term)).toContainEqual(expect.stringMatching(/tests running \(plain\)$/));
  term.write('\x1b[C');
  await expect.poll(ringed(term)).toContainEqual(expect.stringMatching(/^review /));
  term.write('\r');
  await expectTerminal(term.getByText('diff --git a/src/add.ts b/src/add.ts')).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText('mark reviewed')).toBeVisible();

  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  const later = git('commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'merged while reading');
  git('update-ref', 'refs/remotes/origin/main', later);

  term.write('m');
  await expectTerminal(term.getByText(`Mark main as of ${head.slice(0, 7)} reviewed?`)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(later.slice(0, 7))).notToBeVisible();
});
