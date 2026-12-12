/**
 * #2587, Kevin on an L0 review card: "This is a mess... I really can't make heads or tails of it." The flag's comment
 * drew as one bold monospace block about 105 characters wide. A card's comment reads as prose instead: a proportional
 * font at normal weight, about 70 characters wide. The level still shows on the badge and the card's border.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, onTestFinished, test } from 'vitest';

const WAIT_MS = 15_000;

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
});

const serve = (cwd: string) => {
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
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

const flag = (level: number) => ({
  hash: `level${level}`,
  target: 'pr',
  commit: 'abcdef12',
  file: null,
  line: null,
  level,
  html: `<p>${'A long comment that Kevin reads as prose. '.repeat(8)}</p>`,
  source: 'issue #2587',
  created: null,
  images: [],
  reviewed: false,
  reviewedBy: null,
  reviewedOn: null,
  pending: false,
});

/**
 * On a card of every level, the comment's body uses a proportional font (a run of `i` is narrower than a run of `W`),
 * normal weight, and a width capped near 70 characters of its own font.
 */
test.skip("Every level's card body reads as prose: proportional, normal weight, about 70 characters wide", async () => {
  const url = await serve(gitRepo());
  const page: Page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  onTestFinished(() => page.close());
  const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  await page.route('**/api/pane*', route =>
    route.fulfill(json({ state: { builtAt: new Date().toISOString(), main: { state: 'STOP' }, issues: [] }, settings: {}, agents: [] })),
  );
  await page.route('**/api/reviews', route => route.fulfill(json([0, 1, 2, 3, 4].map(flag))));
  await page.route('**/api/reviews/*/diff', route => route.fulfill(json({ files: [], merge: null })));
  await page.goto(url);

  for (const level of [0, 1, 2, 3, 4]) {
    await page.evaluate(hash => {
      location.hash = hash;
    }, `level${level}`);
    const body = page.locator(`#reviews .card.level-${level} .body`);
    await body.waitFor({ timeout: WAIT_MS });
    const look = await body.evaluate(element => {
      const style = getComputedStyle(element);
      const measure = (text: string) => {
        const span = document.createElement('span');
        span.textContent = text;
        span.style.whiteSpace = 'pre';
        element.append(span);
        const { width } = span.getBoundingClientRect();
        span.remove();
        return width;
      };
      return {
        weight: Number(style.fontWeight),
        narrow: measure('i'.repeat(20)),
        wide: measure('W'.repeat(20)),
        maxWidth: Number.parseFloat(style.maxInlineSize),
        ch: measure('0'.repeat(70)) / 70,
      };
    });
    expect({ level, weight: look.weight }).toEqual({ level, weight: 400 });
    expect(look.narrow, `level ${level}: proportional font`).toBeLessThan(look.wide * 0.7);
    expect(look.maxWidth / look.ch, `level ${level}: width in characters`).toBeGreaterThanOrEqual(60);
    expect(look.maxWidth / look.ch, `level ${level}: width in characters`).toBeLessThanOrEqual(80);
  }
}, 60_000);
