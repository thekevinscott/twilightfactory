/** The status row warns when main lags origin/main, which means tf's pulls are failing (#706). */
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { claudeVersion, startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

// origin/main is `ahead` commits past main, the last made `minutes` ago. The repo tracks no branch, so tf can't pull.
const behindRepo = (ahead: number, minutes: number) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-mod-behind-'));
  const date = new Date(Date.now() - minutes * 60_000).toISOString();
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, GIT_COMMITTER_DATE: date },
    }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'protocol.https.allow', 'never');
  git('remote', 'add', 'origin', 'https://github.com/thekevinscott/twilightfactory.git');
  git('commit', '-q', '--allow-empty', '-m', 'init');
  const main = git('rev-parse', 'HEAD');
  for (let i = 0; i < ahead; i += 1) {
    git('commit', '-q', '--allow-empty', '-m', `merged ${i}`);
  }
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  git('reset', '-q', '--hard', main);
  return dir;
};

const start = async (terminal: Parameters<typeof startClaude>[0], cwd: string) => {
  const { log } = await proxyRequests();
  const env = { ...proxyEnv('pr-pane/recent', log), GH_TOKEN: 'gho_mod', TZ: 'UTC' };
  const term = startClaude(terminal, { mod, env, cols: 160, cwd });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  return term;
};

/** Commits made a while ago that main still lacks mean tf could not pull, which Kevin should see (#706). */
test('It shows on the status row that main is behind origin/main once tf has had time to pull it', async ({ terminal }) => {
  const term = await start(terminal, behindRepo(3, 30));
  await expectTerminal(term.getByText(/tests running \(plain\) · ⚠ main is 3 commits behind origin\/main/)).toBeVisible({ timeout: 15_000 });
});

/**
 * Fresh commits on origin/main are normal for a minute, so the warning waits until tf has had time to pull them
 * (#706).
 */
test("It doesn't flag main behind origin/main while tf may still be pulling it", async ({ terminal }) => {
  const term = await start(terminal, behindRepo(1, 0));
  await expectTerminal(term.getByText(/tests running \(plain\)/)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText('behind origin/main')).notToBeVisible();
});
