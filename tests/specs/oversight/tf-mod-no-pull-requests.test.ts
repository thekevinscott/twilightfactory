/**
 * The pane still draws when the repository has open issues and no open pull requests (#1658).
 */
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { claudeVersion, startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

// The claude-code/issue-table fixture with its pull requests taken out, as when the PR queue clears (#1658).
const noPullsFixture = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-no-pulls-'));
  cpSync(fileURLToPath(new URL('../../fixtures/claude-code/issue-table', import.meta.url)), dir, { recursive: true });
  const repo = path.join(dir, 'api.github.com/repos/thekevinscott/twilightfactory');
  const issues = JSON.parse(readFileSync(path.join(repo, 'issues.json'), 'utf8')) as { pull_request?: unknown }[];
  writeFileSync(path.join(repo, 'issues.json'), JSON.stringify(issues.filter(issue => !issue.pull_request)));
  writeFileSync(path.join(repo, 'pulls.json'), '[]');
  return dir;
};

/**
 * The issue-table fixture with its pull requests taken out, as when the PR queue clears. That state once crashed tf's loop
 * (#1658).
 */
test.skip('With open issues and no open pull requests, the loop answers and the pane draws the list', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const term = startClaude(terminal, { mod, env: { ...proxyEnv(noPullsFixture(), log), GH_TOKEN: 'gho_mod' }, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText('#91 Open and in review')).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText('tf crashed')).notToBeVisible();
});
