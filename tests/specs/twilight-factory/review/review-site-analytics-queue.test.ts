/**
 * The analytics tab charts the queue (#3245): how many pull requests were open, how many were opened and how many
 * landed, per bucket of the zoom (#3214). Kevin compared two nights by those numbers, the queue at the start and end of a
 * window and what arrived and landed in it, so reading the chart answers whether the queue is shrinking or growing, and
 * why. tf's own train, split and fork branches are no part of the queue, so they are left out.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { cpSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Browser, chromium } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from 'vitest';

const WAIT_MS = 20_000;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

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

// A pull request as GitHub lists it, opened at `opened` and closed at `closed`, merged or not.
const pull = (number: number, head: string, opened: number, closed?: { at: number; merged: boolean }) => {
  const iso = (at: number | undefined) => (at === undefined ? null : new Date(at).toISOString());
  return {
    number,
    node_id: `PR_${number}`,
    state: closed ? 'closed' : 'open',
    title: head,
    draft: false,
    auto_merge: null,
    labels: [],
    user: { login: 'thekevinbot' },
    html_url: `https://github.com/thekevinscott/twilightfactory/pull/${number}`,
    head: { ref: head, sha: `${number}`.padEnd(40, '0') },
    base: { ref: 'main' },
    created_at: iso(opened),
    updated_at: iso(closed?.at ?? opened),
    closed_at: iso(closed?.at),
    merged_at: iso(closed?.merged ? closed.at : undefined),
  };
};

/** One chart holds the queue: open pull requests at each bucket's end, with those opened and landed in it. */
describe('The queue chart on the analytics tab', () => {
  /**
   * Over the last three local hours one pull request was opened and stays open, two more were opened an hour later, and
   * of those one landed and one closed unmerged. A split train's pull request came and went beside them. Zoomed to hours,
   * the chart reads one open, then three open with two opened, then one open with one landed, and the split train counts
   * nowhere.
   */
  test('Per hour the queue chart shows open pull requests, those opened and those landed, without tf train branches', async () => {
    const hour = new Date();
    hour.setMinutes(0, 0, 0);
    const top = hour.getTime();
    const fixture = mkdtempSync(path.join(tmpdir(), 'tf-queue-'));
    cpSync(fileURLToPath(new URL('../../../fixtures/state/red', import.meta.url)), fixture, { recursive: true });
    const pulls = [
      pull(31, 'issue-31-later', top - 3 * HOUR + 5 * MINUTE),
      pull(32, 'queue-landed', top - 2 * HOUR + 10 * MINUTE, { at: top - HOUR + 20 * MINUTE, merged: true }),
      pull(33, 'queue-closed', top - 2 * HOUR + 20 * MINUTE, { at: top - HOUR + 30 * MINUTE, merged: false }),
      pull(34, 'split-12-a', top - 2 * HOUR + 15 * MINUTE, { at: top - HOUR + 25 * MINUTE, merged: true }),
    ].toSorted((a, b) => (b.updated_at ?? '').localeCompare(a.updated_at ?? ''));
    writeFileSync(path.join(fixture, 'api.github.com/repos/thekevinscott/twilightfactory/pulls?state=all.json'), JSON.stringify(pulls));

    const cwd = gitRepo();
    writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
    const env = startLoop(cwd, { ...process.env, ...proxyEnv(fixture), GH_TOKEN: 'gho_review' });
    const url = await serve(cwd, env);
    const page = await browser.newPage();
    onTestFinished(() => page.close());
    await page.goto(new URL('/analytics/', url).href);

    const pad = (value: number) => String(value).padStart(2, '0');
    const local = (at: number) => {
      const date = new Date(at);
      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
    };
    const label = () => page.locator('#analytics figure[data-metric="queue"] canvas').getAttribute('aria-label', { timeout: WAIT_MS });

    await page.locator('#analytics button[data-zoom="hour"]').click({ timeout: WAIT_MS });
    await expect
      .poll(label, { timeout: WAIT_MS })
      .toBe(
        `queue per hour: ${[
          `${local(top - 3 * HOUR)} open 1 opened 1 landed 0`,
          `${local(top - 2 * HOUR)} open 3 opened 2 landed 0`,
          `${local(top - HOUR)} open 1 opened 0 landed 1`,
          `${local(top)} open 1 opened 0 landed 0`,
        ].join('; ')}`,
      );
  }, 90_000);
});
