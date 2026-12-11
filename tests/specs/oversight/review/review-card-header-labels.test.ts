/**
 * A review card's header reads on its own: the level spelled out, its fields labeled, no bare commit hash, and the row
 * wraps so the subject is never cut off (#2588). Kevin could not make sense of a header of unlabeled tokens. The
 * level's meaning moved to the card's folded details, off the first screen (#2924).
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, onTestFinished, test } from 'vitest';

const WAIT_MS = 15_000;
const REPO = 'thekevinscott/twilightfactory';
const SHA = `4bc6873${'0'.repeat(33)}`;
const TITLE = 'Fix train train-fix-2400 so the culprit goes back to its agent with the failing tests from its run';

const MEANINGS = [
  'changes a state machine or stored state',
  'could break tf or lose work',
  'a guess made without Kevin',
  'a workaround, a shortcut or a known gap',
  'minor, for the record',
];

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

const flag = (level: number) => ({
  hash: `level${level}`,
  target: 'pr',
  commit: SHA,
  file: null,
  line: null,
  level,
  html: '<p>Changes a machine.</p>',
  source: 'issue #2447',
  created: '2026-12-10T00:43:00.000Z',
  images: [],
  reviewed: false,
  reviewedBy: null,
  reviewedOn: null,
  pending: false,
  repo: REPO,
  pr: { number: 2457, title: TITLE },
  subject: null,
});

// The review site showing only `flagged`, with tf's loop stubbed at the browser.
const open = async (url: string, flagged: Record<string, unknown>, width: number) => {
  const page: Page = await browser.newPage({ viewport: { width, height: 900 } });
  onTestFinished(() => page.close());
  const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  await page.route('**/api/pane*', route =>
    route.fulfill(json({ state: { builtAt: new Date().toISOString(), main: { state: 'STOP' }, issues: [] }, settings: {}, agents: [] })),
  );
  await page.route('**/api/reviews', route => route.fulfill(json([flagged])));
  await page.route('**/api/reviews/*/diff', route => route.fulfill(json({ files: [], merge: null })));
  await page.route('**/api/reviews/*/pull-request', route => route.fulfill({ status: 404, contentType: 'application/json', body: '{}' }));
  await page.goto(url);
  await page.locator('#reviews article.card header').waitFor({ timeout: WAIT_MS });
  return page;
};

/**
 * Every level's card says what the level means in its folded details, its header says where the flag came from, and
 * the header shows no seven-character hash, which told Kevin nothing.
 */
test('Each level of review card spells out its meaning in its details, labels its source, and shows no bare commit hash', async () => {
  const url = await serve(gitRepo());
  for (const [level, meaning] of MEANINGS.entries()) {
    const page = await open(url, flag(level), 1600);
    const header = ((await page.locator('#reviews article.card header').textContent()) ?? '').replace(/\s+/g, ' ');
    expect(header).toContain(`L${level}`);
    const details = ((await page.locator('#reviews article.card details.evidence').textContent()) ?? '').replace(/\s+/g, ' ');
    expect(details).toContain(meaning);
    expect(header).toContain('from issue #2447');
    expect(header).not.toMatch(/\b[0-9a-f]{7}\b/);
  }
}, 90_000);

/** On a narrow screen the header wraps rather than cutting off the subject, which sat last in the row. */
test('At a narrow viewport the review card header wraps and shows its whole subject', async () => {
  const url = await serve(gitRepo());
  const page = await open(url, flag(0), 420);
  const fit = await page.evaluate(() => {
    const meta = document.querySelector('#reviews article.card header .meta') as HTMLElement;
    const subject = document.querySelector('#reviews article.card header .subject') as HTMLElement;
    return {
      clipped: meta.scrollWidth > meta.clientWidth,
      right: subject.getBoundingClientRect().right,
      width: document.documentElement.clientWidth,
      text: subject.textContent ?? '',
    };
  });
  expect(fit.text).toContain(TITLE);
  expect(fit.clipped).toBe(false);
  expect(fit.right).toBeLessThanOrEqual(fit.width);
}, 90_000);
