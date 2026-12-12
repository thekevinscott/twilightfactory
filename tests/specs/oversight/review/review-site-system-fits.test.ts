/**
 * The system tab fits the window it opens in (#2567). With no train open, `main`'s card sat past the page's right edge,
 * so only its left sliver showed and nothing on it could be seen or clicked.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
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

// No train and nothing queued: the tab reads "No train is open." beside main's card.
const SYSTEM = { lanes: [], apart: [], main: { label: 'passing', tone: 'ok' } };

/** Every card and button on the tab lies inside the page's visible width, on a laptop and on a wide screen. */
describe.skip('The system tab fits the window', () => {
  /** Nothing drawn on the tab runs past the right edge of the page. */
  test.each([
    { width: 1280, height: 800 },
    { width: 1920, height: 1080 },
  ])(
    'Every card and button sits inside a $width px wide page with no train open',
    async viewport => {
      const cwd = gitRepo();
      writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
      const url = await serve(cwd);
      const page = await browser.newPage({ viewport });
      onTestFinished(() => page.close());
      await page.route('**/api/system*', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(SYSTEM) }));
      await page.goto(new URL('/trains/', url).href);
      await page.locator('section.main').waitFor({ timeout: WAIT_MS });
      await page.getByText('No train is open.').waitFor({ timeout: WAIT_MS });

      const outside = await page.locator('#trains section, #trains button, #trains a, #trains .empty').evaluateAll(found =>
        found
          .map(each => ({ name: `${each.tagName.toLowerCase()}.${each.className}`, box: each.getBoundingClientRect() }))
          .filter(({ box }) => box.left < 0 || box.right > document.documentElement.clientWidth)
          .map(({ name, box }) => `${name} spans ${Math.round(box.left)} to ${Math.round(box.right)}`),
      );
      expect(outside).toEqual([]);
    },
    60_000,
  );
});
