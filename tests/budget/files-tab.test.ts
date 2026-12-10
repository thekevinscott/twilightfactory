/**
 * The review site's files tab budget: how long from a click on the files tab to main's folder tree (#2215). Kevin's
 * aim was under a second: the tab boots VS Code in the browser, and it took long enough to notice. Every pane now
 * loads in under half a second (#2315). Once the page settles, VS Code has loaded in the background (#2557).
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, onTestFinished, test } from 'vitest';

const FILES_TAB_MS = 500;

// Well under the 1 s VS Code budget of #2556: once the page has settled, VS Code has loaded in the background (#2557).
const PRELOADED_MS = 200;

// The page has settled once it has fetched nothing for this long.
const QUIET_MS = 3000;

// Each visit in a fresh browser context, so no visit reads another's HTTP cache.
const VISITS = 3;

// Long enough to see a slow tab's real number rather than a timeout.
const WAIT_MS = 120_000;

const FILES: Record<string, string> = {
  'README.md': '# Demo repo\n\nTop readme.\n',
  'src/main.ts': 'export const hello = () => "hi";\n',
  'docs/guide.md': '# Guide\n',
};

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' });

const serve = async () => {
  const cwd = gitRepo();
  for (const [name, text] of Object.entries(FILES)) {
    mkdirSync(path.dirname(path.join(cwd, name)), { recursive: true });
    writeFileSync(path.join(cwd, name), text);
  }
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-q', '-m', 'files');
  git(cwd, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), `[review.server]\nport = ${45_000 + Math.floor(Math.random() * 5000)}\n`);
  const { log } = await proxyRequests();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('review/review-files', log), GH_TOKEN: 'gho_budget' });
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

// Page-clock ms from the click to the first frame that shows `selector`. Both ends are on the page's own clock:
// Playwright's waitFor polls up to 500ms apart, which read a tree drawn at 600ms as over a second.
const shown = async (page: Page, selector: string) => {
  const drawn = await page.waitForFunction(
    watched => {
      const row = document.querySelector(watched);
      return row?.checkVisibility() && performance.now() - (globalThis as unknown as { clicked: number }).clicked;
    },
    selector,
    { polling: 'raf', timeout: WAIT_MS },
  );
  return Math.round((await drawn.jsonValue()) as number);
};

// From the click on the files tab, on a review page already shown, to the first row of main's folder tree, and to
// VS Code's explorer row for the same folder. The first counts: it is what the tab shows first (#2315).
const visit = async (url: string) => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.goto(url);
    const tab = page.getByRole('link', { name: 'files' });
    await tab.waitFor();
    await page.evaluate(() => {
      document.addEventListener('click', () => Object.assign(globalThis, { clicked: performance.now() }), { capture: true, once: true });
    });
    await tab.click();
    const tree = await shown(page, '#workbench [role="treeitem"][aria-label="docs"]');
    const explorer = await shown(page, '.explorer-folders-view [role="treeitem"][aria-label="docs"]');
    await page.locator('.explorer-folders-view').getByRole('treeitem', { name: 'docs', exact: true }).waitFor();
    return { tree, explorer };
  } finally {
    await context.close();
  }
};

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] as number;

/**
 * The first click after the server starts counts, as does the median of the visits after it, since Kevin's first
 * click on a fresh server is the one he waits on. The tree's first row counts, whether VS Code drew it or the tab
 * showed it while VS Code starts; VS Code's own time is logged. Soft asserts report both numbers when one fails.
 */
test(`The files tab shows main's folder tree within ${FILES_TAB_MS}ms of the click`, { timeout: 600_000 }, async () => {
  const url = await serve();
  const { tree: first, explorer } = await visit(url);
  const visits: { tree: number; explorer: number }[] = [];
  while (visits.length < VISITS) {
    visits.push(await visit(url));
  }
  const later = median(visits.map(({ tree }) => tree));
  // biome-ignore lint/suspicious/noConsole: the CI log keeps the numbers, so the limit can be ratcheted from them.
  console.log(
    `files tab in ms: first click ${first}, median later ${later} (budget ${FILES_TAB_MS}); VS Code's explorer: first click ${explorer}, median later ${median(visits.map(({ explorer: ms }) => ms))}; visits ${JSON.stringify(visits)}`,
  );
  expect.soft(first, 'ms from the first click on the files tab to the folder tree').toBeLessThanOrEqual(FILES_TAB_MS);
  expect.soft(later, 'median ms from a later click on the files tab to the folder tree').toBeLessThanOrEqual(FILES_TAB_MS);
});

/**
 * Once the review page has shown its content, VS Code loads in the background, so the files tab is ready when it is
 * clicked (#2557). Kevin: "load the rest of the page then begin loading it in the background". The visit waits until
 * the page has fetched nothing for a few seconds, then clicks the files tab and times VS Code's own explorer row, not
 * the folder tree the tab shows while VS Code starts.
 */
test(`Once the page settles, the files tab shows VS Code's explorer within ${PRELOADED_MS}ms of the click`, { timeout: 600_000 }, async () => {
  const url = await serve();
  const context = await browser.newContext();
  onTestFinished(() => context.close());
  const page = await context.newPage();
  await page.addInitScript(() => {
    performance.setResourceTimingBufferSize(100_000);
    Object.assign(globalThis, { fetched: performance.now() });
    new PerformanceObserver(() => Object.assign(globalThis, { fetched: performance.now() })).observe({ type: 'resource' });
  });
  await page.goto(url);
  const tab = page.getByRole('link', { name: 'files' });
  await tab.waitFor();
  await page.waitForFunction(quiet => performance.now() - (globalThis as unknown as { fetched: number }).fetched > quiet, QUIET_MS, {
    polling: 250,
    timeout: WAIT_MS,
  });
  await page.evaluate(() => {
    document.addEventListener('click', () => Object.assign(globalThis, { clicked: performance.now() }), { capture: true, once: true });
  });
  await tab.click();
  const explorer = await shown(page, '.explorer-folders-view [role="treeitem"][aria-label="docs"]');
  // biome-ignore lint/suspicious/noConsole: the CI log keeps the numbers, so the limit can be ratcheted from them.
  console.log(`files tab after the page settled, VS Code's explorer in ms: ${explorer} (budget ${PRELOADED_MS})`);
  expect(explorer, "ms from a click on the files tab of a settled page to VS Code's explorer").toBeLessThanOrEqual(PRELOADED_MS);
});
