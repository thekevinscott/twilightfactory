/**
 * An issue blocked by an open issue waits by design, and its row in the pane says so with an emoji of its own, so it
 * no longer looks like one waiting for pickup (#2165). GitHub's blocked-by links are the source. Read through `tf state` and
 * the review site's copy of the pane, which draws rows with the mod's own look (#2370).
 */
import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { type Browser, chromium } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from 'vitest';

const WAIT_MS = 15_000;

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
});

const serve = (cwd: string) => {
  const child: ChildProcess = spawn(cli[0], [...cli.slice(1), 'review-server'], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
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

interface Issue {
  number: number;
  blocked?: true;
  atWork?: true;
  status?: string;
}

// The review site's pane drawing these rows; the loop is stubbed at the browser, so /pane answers exactly them.
const openPane = async (issues: Issue[]) => {
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const url = await serve(cwd);
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  onTestFinished(() => page.close());
  const state = {
    builtAt: new Date().toISOString(),
    main: { state: 'GO', label: 'tests due', tone: 'blue' },
    issues: issues.map(issue => ({ title: `title ${issue.number}`, state: 'open', status: 'UNCLAIMED', ...issue })),
  };
  await page.route('**/api/pane*', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ state, settings: {}, agents: [] }) }),
  );
  await page.goto(new URL('mod/', url).href);
  await page.locator(`.mod-pane .issue-row[data-number="${issues[0]?.number}"]`).waitFor({ timeout: WAIT_MS });
  const cell = (number: number, name: 'emoji' | 'dot') => page.locator(`.mod-pane .issue-row[data-number="${number}"] .${name}`).textContent();
  return { emoji: (number: number) => cell(number, 'emoji'), dot: (number: number) => cell(number, 'dot') };
};

/** The pane's rows carry whether an open issue still blocks each one. */
describe('A blocked issue in the pane', () => {
  /**
   * GitHub counts only open blockers, so a closed blocker leaves the row unblocked. In the fixture an open issue blocks #3,
   * and #4's only blocker has closed.
   */
  test('tf state marks an issue an open issue blocks', async () => {
    const cwd = gitRepo();
    const env = startLoop(cwd, { ...process.env, ...proxyEnv('pane-issues/list'), GH_TOKEN: 'gho_blocked' });
    const { stdout } = await promisify(execFile)(cli[0], [...cli.slice(1), 'state', '--json'], { cwd, env, encoding: 'utf8' });
    const rows: { number: number; blocked?: true }[] = JSON.parse(stdout).issues;
    expect(rows.filter(({ number }) => number === 3 || number === 4).map(({ number, blocked }) => ({ number, blocked }))).toEqual([
      { number: 4, blocked: undefined },
      { number: 3, blocked: true },
    ]);
  }, 60_000);

  /** The lead column shows the blocked emoji, beside the empty dot of an issue no agent has started. */
  test('Its row shows the blocked emoji', async () => {
    const pane = await openPane([{ number: 2, blocked: true }, { number: 1 }]);
    expect(await pane.emoji(2)).toBe('🚧');
    expect(await pane.dot(2)).toBe('◯');
    expect(await pane.emoji(1)).toBe('');
  }, 60_000);

  /** An agent at work or an open pull request says more than the blocker does, so those rows keep their icons. */
  test('Work on it wins over the blocker', async () => {
    const pane = await openPane([
      { number: 2, blocked: true, atWork: true },
      { number: 1, blocked: true, status: 'PR' },
    ]);
    expect(await pane.emoji(2)).not.toBe('🚧');
    expect(await pane.emoji(1)).toBe('🏷️');
  }, 60_000);
});
