/**
 * #2924, Kevin on the review card for the #2775 flag: "This is still too busy. What am I reviewing?" The card showed
 * the pull request's title twice, a level label that didn't fit the flag, and three paragraphs before the one thing to
 * check. A card whose comment has Changed, Why, Risk and Check parts (#2593) now leads with what changed, puts what to
 * check right under it, shows the title once, and folds the level's meaning away.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { type Browser, chromium } from 'playwright-core';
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
  const child: ChildProcess = spawn(cli[0], [...cli.slice(1), 'review-server'], { cwd, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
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

const TITLE = 'Under trains, a forked pull request lands on its own';
const CHANGED = 'Under trains, tf no longer turns on auto-merge for a pull request.';
const CHECK = 'That every open pull request rides a train.';

// The comment as tf's loop renders a labeled flag (#2593).
const part = (name: string, text: string) => `<section class="flag-part" data-part="${name.toLowerCase()}">\n<h4>${name}</h4>\n<p>${text}</p>\n</section>\n`;
const html = [
  part('Changed', CHANGED),
  part('Why', 'The train lands it instead.'),
  part('Risk', 'A pull request left off every train would sit open.'),
  `<aside class="flag-check" data-part="check">\n<h4>Check</h4>\n<p>${CHECK}</p>\n</aside>\n`,
].join('');

const review = {
  hash: 'aaaa',
  target: 'pr',
  commit: '8841ed66',
  file: null,
  line: null,
  level: 0,
  html,
  source: 'issue #2775',
  created: '2026-12-09T10:00:00.000Z',
  images: [],
  reviewed: false,
  reviewedBy: null,
  reviewedOn: null,
  pending: false,
  repo: 'thekevinscott/twilightfactory',
  pr: { number: 2780, title: TITLE },
  subject: null,
};

/**
 * The card's heading is the Changed sentence, the Check sits right under it and above Why and Risk, the pull request's
 * title shows once, and the level's meaning is out of sight until the details are opened.
 */
test.skip('A review card leads with what changed and what to check, shows the title once, and folds the level meaning', async () => {
  const url = await serve(gitRepo());
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  onTestFinished(() => page.close());
  const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  await page.route('**/api/pane*', route =>
    route.fulfill(json({ state: { builtAt: new Date().toISOString(), main: { state: 'STOP' }, issues: [] }, settings: {}, agents: [] })),
  );
  await page.route('**/api/reviews', route => route.fulfill(json([review])));
  await page.route('**/api/reviews/*/diff', route => route.fulfill(json({ files: [], merge: null })));
  await page.route('**/api/reviews/*/pull-request', route =>
    route.fulfill(json({ number: 2780, url: 'https://github.com/thekevinscott/twilightfactory/pull/2780', title: TITLE, html: '<p>The PR body.</p>' })),
  );
  await page.goto(url);

  const card = page.locator('#reviews article.card');
  await card.getByText('The PR body.').waitFor({ state: 'attached', timeout: WAIT_MS });

  const heading = card.locator('h2');
  expect((await heading.textContent())?.trim()).toBe(CHANGED);

  const top = async (locator: ReturnType<typeof card.locator>) => (await locator.boundingBox())?.y ?? Number.NaN;
  const order = [
    await top(heading),
    await top(card.getByText(CHECK, { exact: true })),
    await top(card.getByText('The train lands it instead.', { exact: true })),
    await top(card.getByText('A pull request left off every train would sit open.', { exact: true })),
    await top(card.getByRole('button', { name: 'Mark reviewed' })),
  ];
  expect(order).toEqual([...order].sort((a, b) => a - b));
  expect(new Set(order).size).toBe(order.length);

  // biome-ignore lint/performance/useDomNodeTextContent: only rendered text leaves out the folded sections.
  const shown = await card.evaluate(element => (element as HTMLElement).innerText);
  expect(shown.split(TITLE).length - 1).toBe(1);
  expect(shown).not.toContain('changes a state machine or stored state');
  expect(await card.textContent()).toContain('changes a state machine or stored state');
}, 60_000);
