/**
 * A review card reads top-down: a heading with the title of the pull request the flag came from, the flag's comment,
 * the actions, then the evidence, collapsed (#2586). Kevin, on the card for #2447: "This is a mess... I really can't
 * make heads or tails of it." The controls used to come before the point, with nothing saying what the card was about.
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

const TITLE = 'Train fixers push their commits as they land';

const review = {
  hash: 'aaaa',
  target: 'pr',
  commit: '8841ed66',
  file: null,
  line: null,
  level: 0,
  html: '<p>Changes a machine.</p>',
  source: 'issue #2447',
  created: '2026-12-09T10:00:00.000Z',
  images: [],
  reviewed: false,
  reviewedBy: null,
  reviewedOn: null,
  pending: false,
  repo: 'thekevinscott/twilightfactory',
  pr: { number: 2450, title: TITLE },
  subject: null,
};

const file = (at: string) => ({
  path: at,
  hunks: [{ oldStart: 1, newStart: 1, lines: [{ kind: 'add', old: null, new: 1, text: `in ${at}` }] }],
  lines: [`in ${at}`],
});

/**
 * The heading names the pull request, and the comment, Mark reviewed and the evidence toggle follow it in that order.
 * The hidden-files control lives inside the evidence, so it shows only once the evidence is opened.
 */
test.skip('A review card shows its heading, comment, actions and collapsed evidence in that order', async () => {
  const url = await serve(gitRepo());
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  onTestFinished(() => page.close());
  const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  await page.route('**/api/pane*', route =>
    route.fulfill(json({ state: { builtAt: new Date().toISOString(), main: { state: 'STOP' }, issues: [] }, settings: {}, agents: [] })),
  );
  await page.route('**/api/reviews', route => route.fulfill(json([review])));
  await page.route('**/api/reviews/*/diff', route =>
    route.fulfill(json({ files: [file('src/a.ts'), file('.tf/review/aaaa/comment.toml')], merge: 'fedcba98' })),
  );
  await page.route('**/api/reviews/*/pull-request', route =>
    route.fulfill(json({ number: 2450, url: 'https://github.com/thekevinscott/twilightfactory/pull/2450', title: TITLE, html: '<p>The PR body.</p>' })),
  );
  await page.goto(url);

  const card = page.locator('#reviews article.card');
  await card.getByText('The PR body.').waitFor({ state: 'attached', timeout: WAIT_MS });
  const evidence = card.locator('summary', { hasText: /evidence/i });
  await expect.poll(() => evidence.count(), { timeout: WAIT_MS }).toBe(1);

  const heading = card.getByRole('heading', { name: TITLE, exact: true });
  expect(await heading.count()).toBe(1);

  const top = async (locator: ReturnType<typeof card.locator>) => (await locator.boundingBox())?.y ?? Number.NaN;
  const order = [
    await top(heading),
    await top(card.getByText('Changes a machine.', { exact: true })),
    await top(card.getByRole('button', { name: 'Mark reviewed' })),
    await top(evidence),
  ];
  expect(order).toEqual([...order].sort((a, b) => a - b));
  expect(new Set(order).size).toBe(4);

  const hiddenFiles = card.getByLabel(/\.tf\/.*\.github\//);
  expect(await hiddenFiles.isVisible()).toBe(false);
  expect(await page.getByText('The PR body.').isVisible()).toBe(false);

  await evidence.click();
  await hiddenFiles.waitFor({ timeout: WAIT_MS });
  expect(await hiddenFiles.getAttribute('type')).toBe('checkbox');
}, 60_000);
