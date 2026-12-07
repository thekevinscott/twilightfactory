import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

// origin/main holds one file added after the commit a review record covers.
const reviewedRepo = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-mod-columns-'));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd: dir, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'protocol.https.allow', 'never');
  git('remote', 'add', 'origin', 'https://github.com/thekevinscott/twilightfactory.git');
  git('commit', '-q', '--allow-empty', '-m', 'reviewed');
  const covered = git('rev-parse', 'HEAD');
  mkdirSync(path.join(dir, 'reviews'));
  writeFileSync(path.join(dir, 'reviews/first.md'), `---\ncommit: ${covered}\n---\n`);
  writeFileSync(path.join(dir, 'added.txt'), 'a line nobody has reviewed\n');
  git('add', '.');
  git('commit', '-q', '-m', 'unreviewed');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  return dir;
};

const REVIEW = /review [▱▰]+ \d+\/\d+/;

for (const cols of [160, 200]) {
  test(`At ${cols} columns the status row puts the state left, the review bar centered and release due right`, async ({ terminal }) => {
    const { log } = await proxyRequests();
    const env = { ...proxyEnv('pr-pane/release-due', log), GH_TOKEN: 'gho_mod' };
    const term = startClaude(terminal, { mod, env, cols, cwd: reviewedRepo() });
    await expectTerminal(term.getByText(/tests running \(plain\)\s+review [▱▰]+ \d+\/\d+\s+release due/)).toBeVisible({ timeout: 15_000 });
    const [state] = term.getByText('🟢').cells;
    const review = term.getByText(REVIEW).cells;
    const release = term.getByText('release due').cells;
    const left = state?.col ?? 0;
    const right = (release.at(-1)?.col ?? 0) + 1;
    const reviewStart = review[0]?.col ?? 0;
    const reviewEnd = (review.at(-1)?.col ?? 0) + 1;
    expect(review[0]?.row).toBe(state?.row);
    expect(release[0]?.row).toBe(state?.row);
    // The robot and settings buttons sit right of release (#1239).
    expect(right).toBeGreaterThan(cols - 10);
    expect(Math.abs((reviewStart - left) - (right - reviewEnd))).toBeLessThanOrEqual(1);
  }, 60_000);
}
