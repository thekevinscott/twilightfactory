/**
 * The analytics tab shows the bugs `tf throughput` counts (#3211): per day, the bugs filed and fixed, and tf's own issues
 * for a failing `main`, labeled `red`, apart from them. Both read tf's local copy of the issues and the merges on main
 * the same way, so the tab and the command never disagree.
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type Browser, chromium } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from 'vitest';

const WAIT_MS = 20_000;

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
});

const serve = (cwd: string, env: Record<string, string | undefined>) => {
  const child: ChildProcess = spawn(cli[0], [...cli.slice(1), 'review-server'], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  onTestFinished(() => {
    child.kill('SIGKILL');
  });
  return new Promise<string>((resolve, reject) => {
    let out = '';
    child.stdout?.on('data', chunk => {
      out += String(chunk);
      if (out.includes('\n')) {
        resolve(out.split('\n')[0] ?? '');
      }
    });
    child.on('exit', code => reject(new Error(`review-server exited ${code} before printing a URL`)));
  });
};

const merged = (cwd: string, branch: string, pullRequest: number, at: string) => {
  const env = { ...process.env, GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at };
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, env, stdio: 'ignore' });
  git('checkout', '-q', '-b', branch);
  writeFileSync(path.join(cwd, `${branch}.txt`), 'line\n');
  git('add', '.');
  git('commit', '-q', '-m', branch);
  git('checkout', '-q', 'main');
  git('merge', '-q', '--no-ff', '-m', `Merge pull request #${pullRequest} from thekevinbot/${branch}`, branch);
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
};

// An issue in tf's local copy, as the loop writes it from GitHub (#2659). Numbers past the fixture's own issues, which are months older.
const filed = (cwd: string, number: number, labels: string[], createdAt: string) => {
  const dir = path.join(cwd, '.twilightfactory/issues');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, `${number}.json`), JSON.stringify({ number, title: `Issue ${number}`, state: 'open', labels, createdAt, comments: [] }));
};

/** The bug counts sit on the analytics tab in their own table, one row per day. */
describe("tf throughput's bugs on the analytics tab", () => {
  /** Yesterday bug #901 and red #902 were filed, and #901's fix merged: one bug filed and fixed, one red filed. */
  test('Analytics shows bugs and red issues filed and fixed per day', async () => {
    const cwd = gitRepo();
    const day = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    filed(cwd, 901, ['bug'], `${day}T08:00:00Z`);
    filed(cwd, 902, ['red'], `${day}T09:00:00Z`);
    merged(cwd, 'issue-901', 903, `${day}T10:00:00Z`);
    writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
    const env = startLoop(cwd, { ...process.env, ...proxyEnv('issues-history'), GH_TOKEN: 'gho_review_bugs' });
    const url = await serve(cwd, env);
    const page = await browser.newPage();
    onTestFinished(() => page.close());
    await page.goto(new URL('/analytics/', url).href);

    const shown = () =>
      page
        .locator('#analytics .bugs tr[data-day]')
        .evaluateAll(rows =>
          rows.map(row => [
            (row as HTMLElement).dataset.day,
            ...[...row.querySelectorAll('[data-kind]')].map(cell => [(cell as HTMLElement).dataset.kind, cell.textContent]),
          ]),
        );
    await expect.poll(shown, { timeout: WAIT_MS }).toEqual([[day, ['bugs-filed', '1'], ['bugs-fixed', '1'], ['red-filed', '1'], ['red-fixed', '0']]]);
  }, 90_000);
});
