/**
 * The analytics tab charts the issues filed over time, split by who filed them, so a night's backlog shows where it came
 * from (#3246). The source comes from what each issue already carries: `red` for tf's failing-main fixers, a scheduled
 * agent's label for that agent, and otherwise the issue's author, which is the bot for issues the orchestrator files.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Browser, chromium } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from 'vitest';

const WAIT_MS = 20_000;
const MINUTE = 60_000;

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

// An issue as GitHub's issue list returns it.
const issue = (number: number, at: number, login: string, labels: string[], pullRequest = false) => ({
  id: number,
  number,
  title: `issue ${number}`,
  state: 'open',
  user: { login },
  labels: labels.map(name => ({ name })),
  created_at: new Date(at).toISOString(),
  updated_at: new Date(at).toISOString(),
  html_url: `https://github.com/thekevinscott/twilightfactory/issues/${number}`,
  ...(pullRequest ? { pull_request: { url: '' } } : {}),
});

// The failing-main fixture, with the repository's issues of every state, newest first, as the issue list answers them.
const fixture = (issues: unknown[]) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-filed-'));
  cpSync(fileURLToPath(new URL('../../../fixtures/state/red', import.meta.url)), dir, { recursive: true });
  writeFileSync(path.join(dir, 'api.github.com/repos/thekevinscott/twilightfactory/issues?state=all.json'), JSON.stringify(issues));
  return dir;
};

/** Issues filed over time, one stacked bar per bucket with a part for each source. */
describe('Issues filed by source on the analytics tab', () => {
  /**
   * In the last hour tf filed a failing-main fixer and the tests-speed agent filed a speed-up in one minute, and in the
   * next the bot filed an unlabeled issue and someone else filed a bug. Zoomed in to minutes, the filed chart has a part
   * of one for each source in its minute. A pull request in the same list is not an issue and counts for nothing.
   */
  test('The filed chart splits each minute by failing main, each scheduled agent and the author of the rest', async () => {
    const cwd = gitRepo();
    mkdirSync(path.join(cwd, 'agents/tests-speed'), { recursive: true });
    writeFileSync(path.join(cwd, 'agents/tests-speed/agent.json'), JSON.stringify({ cron: '0 4 * * *', label: 'speed', active: false }));
    writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
    const hour = new Date();
    hour.setMinutes(0, 0, 0);
    const first = hour.getTime() - 30 * MINUTE;
    const second = first + MINUTE;
    const issues = [
      issue(16, second + 1000, 'thekevinbot', [], true),
      issue(15, second + 1000, 'octocat', ['bug']),
      issue(14, second, 'thekevinbot', []),
      issue(13, first + 1000, 'thekevinbot', ['speed']),
      issue(12, first, 'thekevinbot', ['red', 'claim']),
    ];
    const env = startLoop(cwd, { ...process.env, ...proxyEnv(fixture(issues)), GH_TOKEN: 'gho_review' });
    const url = await serve(cwd, env);
    const page = await browser.newPage();
    onTestFinished(() => page.close());
    await page.goto(new URL('/analytics/', url).href);

    const parts = () =>
      page.locator('#analytics svg.chart[data-metric="filed"] rect[data-source]').evaluateAll(rects =>
        rects
          .map(rect => {
            const { start, source, value } = (rect as SVGElement).dataset;
            return [Number(start), source, Number(value)] as const;
          })
          .filter(([, , value]) => value !== 0)
          .sort(([a, x], [b, y]) => a - b || String(x).localeCompare(String(y))),
      );

    await page.locator('#analytics button[data-zoom="minute"]').click({ timeout: WAIT_MS });
    await expect.poll(parts, { timeout: WAIT_MS }).toEqual([
      [first, 'failing main', 1],
      [first, 'tests-speed', 1],
      [second, 'octocat', 1],
      [second, 'thekevinbot', 1],
    ]);
  }, 90_000);
});
