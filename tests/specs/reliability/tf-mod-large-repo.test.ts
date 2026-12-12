/**
 * The pane must still draw in a repository with thousands of open issues and pull requests (#1437). Claude Code skips a
 * render whose tree passes 20000 nodes, which once left the pane blank (#870).
 */
import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect, vi } from 'vitest';
import { claudeVersion, startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

// 400 of each fit under the cap even with every row drawn; 2000 do not.
const COUNT = 2000;
const repoUrl = 'https://github.com/thekevinscott/twilightfactory';
const stamp = (index: number) => new Date(Date.UTC(2026, 10, 1) + index * 60_000).toISOString().replace('.000', '');

const issue = (number: number) => ({
  number,
  node_id: `I_node${number}`,
  title: `Issue number ${number}`,
  body: null,
  html_url: `${repoUrl}/issues/${number}`,
  state: 'open',
  user: { login: 'thekevinbot' },
  labels: [],
  created_at: stamp(number),
  updated_at: stamp(number),
  closed_at: null,
});

const pullRequest = (number: number, fixes: number) => ({
  number,
  node_id: `PR_node${number}`,
  title: `Fix issue ${fixes}`,
  body: `Fixes #${fixes}`,
  html_url: `${repoUrl}/pull/${number}`,
  draft: false,
  user: { login: 'thekevinbot' },
  head: { ref: `issue-${fixes}`, sha: `sha${number}` },
  base: { ref: 'main' },
  created_at: stamp(number),
  updated_at: stamp(number),
  closed_at: null,
  merged_at: null,
  auto_merge: null,
});

// The claude-code/issue-table fixture with its issues and pull requests swapped for hundreds of each.
const largeFixture = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-large-repo-'));
  cpSync(fileURLToPath(new URL('../../fixtures/claude-code/issue-table', import.meta.url)), dir, { recursive: true });
  const repo = path.join(dir, 'api.github.com/repos/thekevinscott/twilightfactory');
  const numbers = Array.from({ length: COUNT }, (_, index) => index + 1);
  const pulls = numbers.map(number => pullRequest(number + COUNT, number));
  const issues = [
    ...numbers.map(issue),
    ...pulls.map(({ number, title }) => ({
      ...issue(number),
      title,
      html_url: `${repoUrl}/pull/${number}`,
      pull_request: { url: `https://api.github.com/repos/thekevinscott/twilightfactory/pulls/${number}` },
    })),
  ].reverse();
  writeFileSync(path.join(repo, 'issues.json'), JSON.stringify(issues));
  writeFileSync(path.join(repo, 'pulls.json'), JSON.stringify(pulls.reverse()));
  return dir;
};

// The mod's debug line once its pane holds the state read it asked for last, with none asked after it (#3681).
const drawn = (debugFile: string) =>
  vi.waitFor(
    () => {
      if (!(existsSync(debugFile) && readFileSync(debugFile, 'utf8').includes('tf: drew the newest state read'))) {
        throw new Error('the mod has not drawn a state read yet');
      }
    },
    { timeout: 15_000 },
  );

/**
 * The issue-table fixture with 2000 issues and 2000 pull requests; 400 of each fit under the cap even with every row
 * drawn. Claude Code skips a ui.render whose tree passes 20000 nodes and says so in the pane (#870, #1437).
 */
test.skip('With thousands of issues and pull requests, the pane draws and no render is skipped', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const debugFile = path.join(mkdtempSync(path.join(tmpdir(), 'tf-large-repo-debug-')), 'debug.log');
  const term = startClaude(terminal, { mod, env: { ...proxyEnv(largeFixture(), log), GH_TOKEN: 'gho_mod' }, cols: 160, cwd: gitRepo(), debugFile });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText('tests running (plain)')).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/#\d+ Issue number \d+/)).toBeVisible({ timeout: 15_000 });
  await drawn(debugFile);
  expect(term.getByText('skipped').cells).toHaveLength(0);
});
