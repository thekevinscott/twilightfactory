/**
 * The analytics tab charts the issues filed over time, split by who filed them, so a night's backlog shows where it came
 * from (#3246). The source comes from what each issue already carries: `red` for tf's failing-main fixers, a scheduled
 * agent's label for that agent, and otherwise the issue's author, which is the bot for issues the orchestrator files.
 * The chart reads tf's local copy of the issues, never GitHub: the review site makes no GitHub reads (#3273).
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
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

// An issue as tf's loop keeps it in its local copy under `.twilightfactory/issues/`, which the chart reads instead of
// GitHub (#3273).
const issue = (cwd: string, number: number, at: number, author: string, labels: string[]) => {
  const dir = path.join(cwd, '.twilightfactory/issues');
  mkdirSync(dir, { recursive: true });
  const file = {
    number,
    title: `issue ${number}`,
    body: '',
    state: 'open',
    labels,
    author,
    url: `https://github.com/thekevinscott/twilightfactory/issues/${number}`,
    createdAt: new Date(at).toISOString(),
    comments: [],
  };
  writeFileSync(path.join(dir, `${number}.json`), JSON.stringify(file));
};

/** Issues filed over time, one stacked bar per bucket with a part for each source, drawn on a canvas like the other charts (#3259). */
describe('Issues filed by source on the analytics tab', () => {
  /**
   * In the last hour tf filed a failing-main fixer and the tests-speed agent filed a speed-up in one minute, and in the
   * next the bot filed an unlabeled issue and someone else filed a bug. Zoomed in to minutes, the filed chart has a part
   * of one for each source in its minute, which its canvas names. The issues come from tf's local copy, and GitHub's issue list has none, so a
   * chart read from GitHub would be empty (#3273).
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
    issue(cwd, 15, second + 1000, 'octocat', ['bug']);
    issue(cwd, 14, second, 'thekevinbot', []);
    issue(cwd, 13, first + 1000, 'thekevinbot', ['speed']);
    issue(cwd, 12, first, 'thekevinbot', ['red', 'claim']);
    const env = startLoop(cwd, { ...process.env, ...proxyEnv('state/red'), GH_TOKEN: 'gho_review' });
    const url = await serve(cwd, env);
    const page = await browser.newPage();
    onTestFinished(() => page.close());
    await page.goto(new URL('/analytics/', url).href);

    const pad = (value: number) => String(value).padStart(2, '0');
    const local = (at: number) => {
      const date = new Date(at);
      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
    };
    const label = () => page.locator('#analytics figure[data-chart="filed"] canvas').getAttribute('aria-label', { timeout: WAIT_MS });

    try {
      await page.locator('#analytics button[data-zoom="minute"]').click({ timeout: WAIT_MS });
    } catch (error) {
      const api = await page.evaluate(async () => {
        const r = await fetch('/api/analytics');
        return `${r.status} ${(await r.text()).slice(0, 1500)}`;
      });
      throw new Error(`DEBUG api=${api} body=${(await page.locator('body').textContent())?.slice(0, 1500)}`, { cause: error });
    }
    await expect
      .poll(label, { timeout: WAIT_MS })
      .toBe(`filed per minute: ${local(first)} failing main 1, ${local(first)} tests-speed 1, ${local(second)} octocat 1, ${local(second)} thekevinbot 1`);
  }, 90_000);
});
