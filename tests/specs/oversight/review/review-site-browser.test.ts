/**
 * The review site as a user sees it, in Chromium, against a review server that reads through tf's loop (#1474), from
 * #1513. It covers one card at a time (#1473), no counts (#1501, #1505), the level filter (#2589), Mark reviewed
 * (#1506), no Skip (#1946), and live reload (#1482).
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, onTestFinished, test } from 'vitest';

const WAIT_MS = 15_000;

const FLAGS: Record<string, string> = {
  aaaa: 'target = "pr"\nlevel = 0\ncomment = "Changes a machine."\nsource = "issue #1513"\n',
  bbbb: 'target = "pr"\nlevel = 2\ncomment = "A guess made alone."\nsource = "issue #1513"\n',
  cccc: 'target = "pr"\nlevel = 4\ncomment = "For the record."\nsource = "issue #1513"\n',
};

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

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

const review = (cwd: string, hash: string, toml: string) => {
  const dir = path.join(cwd, '.tf', 'review', hash);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'comment.toml'), toml);
};

// The flags are on origin/main, which Mark reviewed commits onto as the checkout's user, and origin pushes to a bare
// repo of the test's own.
const openSite = async (flags: Record<string, string>) => {
  const cwd = gitRepo();
  git(cwd, 'config', 'user.name', 'tf');
  git(cwd, 'config', 'user.email', 'tf@example.com');
  for (const [hash, toml] of Object.entries(flags)) {
    review(cwd, hash, toml);
  }
  if (Object.keys(flags).length > 0) {
    git(cwd, 'add', '.tf');
    git(cwd, 'commit', '-q', '-m', 'flags');
    git(cwd, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  }
  const bare = mkdtempSync(path.join(tmpdir(), 'tf-review-origin-'));
  execFileSync('git', ['init', '-q', '--bare', bare]);
  git(cwd, 'config', 'remote.origin.pushurl', bare);
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const { log } = await proxyRequests();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('review/review-files', log), GH_TOKEN: 'gho_review' });
  const url = await serve(cwd, env);
  const page = await browser.newPage();
  onTestFinished(() => page.close());
  await page.goto(url);
  return { cwd, bare, page };
};

const levels = async (page: Page) => {
  await page.getByRole('button', { name: 'All', exact: true }).waitFor({ timeout: WAIT_MS });
  return (await page.locator('.deck .levels button').allInnerTexts()).map(text => text.replace(/\s+/g, ' ').trim());
};

const noCounts = async (page: Page) => {
  // biome-ignore lint/performance/useDomNodeTextContent: the text a user sees; textContent includes the page's script.
  const text = await page.locator('body').innerText();
  // biome-ignore lint/suspicious/noMisplacedAssertion: called only from inside tests.
  expect(text).not.toMatch(/\b\d+ (?:open|unreviewed|reviewed|at level)\b/);
  // biome-ignore lint/suspicious/noMisplacedAssertion: called only from inside tests.
  expect(text).not.toMatch(/\b\d+ ?(?:\/|of) ?\d+\b/);
};

const showing = async (page: Page, text: string) => {
  await page.locator('article.card', { hasText: text }).waitFor({ timeout: WAIT_MS });
  // biome-ignore lint/suspicious/noMisplacedAssertion: called only from inside tests.
  expect(await page.locator('article.card').count()).toBe(1);
};

/**
 * The site is a feed to dip into, not an inbox to clear, so it shows no totals and no "2 of 3" (#1501, #1505). Its
 * level buttons are plain filters with no counts (#2589, #2608). Stepping stops at either end instead of wrapping.
 */
test('The review page shows one card at a time, stepped by the arrow buttons and keys, with no counts or position', async () => {
  const { page } = await openSite(FLAGS);
  const back = page.getByRole('button', { name: 'previous' });
  const forward = page.getByRole('button', { name: 'next' });

  await showing(page, 'Changes a machine.');
  expect(await back.isDisabled()).toBe(true);
  expect(await levels(page)).toEqual(['All', 'L0', 'L2', 'L4']);
  await noCounts(page);

  await forward.click();
  await showing(page, 'A guess made alone.');
  await page.keyboard.press('ArrowRight');
  await showing(page, 'For the record.');
  expect(await forward.isDisabled()).toBe(true);
  await page.keyboard.press('ArrowRight');
  await showing(page, 'For the record.');

  await page.keyboard.press('ArrowLeft');
  await showing(page, 'A guess made alone.');
  await back.click();
  await showing(page, 'Changes a machine.');
}, 45_000);

/**
 * Mark reviewed moves on to the next unreviewed card (#2589), and the page still shows no counts. The marked card stays
 * reachable by the arrows, marked as waiting on its pull request. A card has no Skip button (#1946).
 */
test('Mark reviewed moves to the next unreviewed card, and a card has no Skip button', async () => {
  const { bare, page } = await openSite(FLAGS);
  await showing(page, 'Changes a machine.');
  expect(await page.getByRole('button', { name: 'Skip' }).count()).toBe(0);

  await page.keyboard.press('ArrowRight');
  await showing(page, 'A guess made alone.');
  await page.getByRole('button', { name: 'Mark reviewed' }).click();
  await showing(page, 'For the record.');
  expect(await levels(page)).toEqual(['All', 'L0', 'L2', 'L4']);
  await noCounts(page);

  await page.keyboard.press('ArrowRight');
  await page.locator('article.card .status', { hasText: 'marked reviewed; its PR merges into main' }).waitFor({ timeout: WAIT_MS });
  await showing(page, 'A guess made alone.');
  expect(await page.getByRole('button', { name: 'Mark reviewed' }).count()).toBe(0);
  expect(git(bare, 'diff', '--name-only', 'review-marks^', 'review-marks')).toBe('.tf/review/bbbb/comment.toml');
}, 45_000);

/**
 * Clicking a level leaves only that level's cards in the deck, so Kevin can work one level at a time (#2589). The
 * extra flag shares its pull request with the others, so the deck groups it beside them (#2590) and All has a card
 * after it.
 */
test("Clicking a level leaves only that level's cards reachable by the arrows", async () => {
  const { page } = await openSite({ ...FLAGS, dddd: 'target = "pr"\nlevel = 0\ncomment = "Another machine."\nsource = "issue #1513"\n' });
  const forward = page.getByRole('button', { name: 'next' });
  await showing(page, 'Changes a machine.');

  await page.getByRole('button', { name: 'L0', exact: true }).click();
  expect(await page.getByRole('button', { name: 'L0', exact: true }).getAttribute('aria-pressed')).toBe('true');
  await forward.click();
  await showing(page, 'Another machine.');
  expect(await forward.isDisabled()).toBe(true);
  await page.keyboard.press('ArrowRight');
  await showing(page, 'Another machine.');

  await page.getByRole('button', { name: 'All', exact: true }).click();
  await forward.click();
  await showing(page, 'A guess made alone.');
}, 45_000);

/** A flag an agent commits while the page is open appears on its own, so Kevin never has to reload. */
test('With the review page open, a new review file shows up without a reload', async () => {
  const { cwd, page } = await openSite({});
  await page.getByText('No review files in .tf/review/.').waitFor({ timeout: WAIT_MS });

  review(cwd, 'ffff', 'target = "pr"\nlevel = 3\ncomment = "Shows by itself."\n');

  await showing(page, 'Shows by itself.');
}, 45_000);

/** The URL's fragment names the card on screen, so a reload, a shared link and back or forward land on it (#1947). */
test("The page's URL fragment follows the card on screen, and opening a fragment shows its card", async () => {
  const { page } = await openSite(FLAGS);
  await showing(page, 'Changes a machine.');
  expect(new URL(page.url()).hash).toBe('#aaaa');

  await page.keyboard.press('ArrowRight');
  await showing(page, 'A guess made alone.');
  expect(new URL(page.url()).hash).toBe('#bbbb');
  await page.getByRole('button', { name: 'next' }).click();
  await showing(page, 'For the record.');
  expect(new URL(page.url()).hash).toBe('#cccc');

  await page.goBack();
  await showing(page, 'A guess made alone.');
  expect(new URL(page.url()).hash).toBe('#bbbb');
  await page.goForward();
  await showing(page, 'For the record.');

  await page.reload();
  await showing(page, 'For the record.');
  expect(new URL(page.url()).hash).toBe('#cccc');
}, 45_000);

/**
 * A failed Mark reviewed says so. The page used to ignore the answer and reload, so a failure left the card unmarked
 * with no reason (#2251). The loop answers 404 when it can't find the file, and a broken loop answers 500.
 */
test.each([
  { status: 500, body: { error: 'git push failed' }, says: /git push failed/ },
  { status: 404, body: { found: false }, says: /not found|404/i },
])(
  'When Mark reviewed answers $status, the page shows an error and the card is not marked pending',
  async ({ status, body, says }) => {
    const { page } = await openSite(FLAGS);
    await showing(page, 'Changes a machine.');
    await page.route('**/api/reviews/*/reviewed', route => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) }));

    await page.getByRole('button', { name: 'Mark reviewed' }).click();

    await page.getByRole('alert').filter({ hasText: says }).waitFor({ timeout: WAIT_MS });
    await showing(page, 'Changes a machine.');
    expect(await page.locator('article.card.pending').count()).toBe(0);
    expect(await page.locator('article.card .status', { hasText: 'marked reviewed' }).count()).toBe(0);
    expect(await page.getByRole('button', { name: 'Mark reviewed' }).isEnabled()).toBe(true);
  },
  45_000,
);
