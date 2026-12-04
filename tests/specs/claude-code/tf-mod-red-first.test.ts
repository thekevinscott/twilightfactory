import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { claudeVersion, startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

// origin/<branch> as a fetch leaves it: one commit past main per file list, oldest first.
const pushBranch = (cwd: string, branch: string, commits: string[][]) => {
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, stdio: 'ignore' });
  git('checkout', '-q', '-b', branch, 'main');
  for (const files of commits) {
    for (const file of files) {
      mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
      writeFileSync(path.join(cwd, file), branch);
    }
    git('add', '.');
    git('commit', '-q', '-m', files.join(' '));
  }
  git('update-ref', `refs/remotes/origin/${branch}`, 'HEAD');
  git('checkout', '-q', 'main');
};

// #92 has no Red: in its body, #94's first commit changes code outside tests/, and #96 did it right.
test('A row is marked when its pull request skipped the failing test first', async ({ terminal }) => {
  const cwd = gitRepo();
  pushBranch(cwd, 'issue-91', [['tests/specs/thing.test.ts'], ['src/thing.ts']]);
  pushBranch(cwd, 'issue-93', [['src/thing.ts', 'tests/specs/thing.test.ts']]);
  pushBranch(cwd, 'issue-95', [['tests/specs/thing.test.ts'], ['src/thing.ts']]);
  const { log } = await proxyRequests();
  const term = startClaude(terminal, { mod, env: { ...proxyEnv('tf-mod/red-first', log), GH_TOKEN: 'gho_mod' }, cols: 160, cwd });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/#95 Specced first/)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/#91 Merged without a spec .*no failing test first/)).toBeVisible();
  await expectTerminal(term.getByText(/#93 Fixed before its spec .*no failing test first/)).toBeVisible();
  expect(term.getByText(/#95 Specced first .*no failing test first/).cells).toEqual([]);
}, 40_000);
