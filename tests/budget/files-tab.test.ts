/**
 * The review site's files tab budget: how long from a click on the files tab to main's folder tree (#2215). Kevin's
 * aim was under a second: the tab boots VS Code in the browser, and it took long enough to notice. Every pane now
 * loads in under half a second (#2315).
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type Browser, chromium } from 'playwright-core';
import { afterAll, beforeAll, expect, onTestFinished, test } from 'vitest';

const FILES_TAB_MS = 500;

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

// From the click on the files tab, on a review page already shown, to the first frame that shows the tree's row. Both
// ends are on the page's own clock: Playwright's waitFor polls up to 500ms apart, which read a tree drawn at 600ms as
// over a second.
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
    const drawn = await page.waitForFunction(
      () => {
        const row = document.querySelector('.explorer-folders-view [role="treeitem"][aria-label="docs"]');
        return row?.checkVisibility() && performance.now() - (globalThis as unknown as { clicked: number }).clicked;
      },
      undefined,
      { polling: 'raf', timeout: WAIT_MS },
    );
    const took = (await drawn.jsonValue()) as number;
    const timings = await page.evaluate(() => {
      const c = (globalThis as unknown as { clicked: number }).clicked;
      return performance
        .getEntriesByType('resource')
        .filter(
          e =>
            e.startTime >= c - 5 &&
            (e.name.includes('/api/') || e.name.endsWith('files.js') || e.name.includes('rolldown') || e.name.includes('Iframe') || e.name.includes('codicon')),
        )
        .map(e => `${Math.round(e.startTime - c)}-${Math.round(e.responseEnd - c)} ${e.name.replace(location.origin, '')}`)
        .join(' ')
        .replaceAll('/workbench/assets/', '')
        .replaceAll('/api/files/', 'F:')
        .replace(/\?parentOrigin[^ ]*/g, '');
    });
    probes.push(
      `VISIT ${Math.round(took)} loaded-at ${Math.round(await page.evaluate(() => performance.getEntriesByType('navigation')[0]?.duration ?? 0))}\n${timings}`,
    );
    await page.locator('.explorer-folders-view').getByRole('treeitem', { name: 'docs', exact: true }).waitFor();
    return Math.round(took);
  } finally {
    await context.close();
  }
};

const probes: string[] = [];
const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] as number;

/**
 * The first click after the server starts counts, as does the median of the visits after it, since Kevin's first
 * click on a fresh server is the one he waits on. Soft asserts report both numbers when one fails.
 */
test(`The files tab shows main's folder tree within ${FILES_TAB_MS}ms of the click`, { timeout: 600_000 }, async () => {
  const url = await serve();
  const first = await visit(url);
  const visits: number[] = [];
  while (visits.length < VISITS) {
    visits.push(await visit(url));
  }
  const later = median(visits);
  // biome-ignore lint/suspicious/noConsole: the CI log keeps the numbers, so the limit can be ratcheted from them.
  console.log(`files tab in ms: first click ${first}, median later ${later} (budget ${FILES_TAB_MS}); visits ${JSON.stringify(visits)}`);
  expect(1, `PROBE ${probes.join(' || ')}`).toBe(0);
  expect.soft(first, 'ms from the first click on the files tab to the folder tree').toBeLessThanOrEqual(FILES_TAB_MS);
  expect.soft(later, 'median ms from a later click on the files tab to the folder tree').toBeLessThanOrEqual(FILES_TAB_MS);
});
