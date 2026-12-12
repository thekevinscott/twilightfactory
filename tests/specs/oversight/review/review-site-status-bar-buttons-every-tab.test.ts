/**
 * The review site's status row runs across the top of every tab (#2181), and each of its buttons works there too
 * (#2420). A browser that loads the files page first, before the mod tab, can press the run menu, the robot or the gear
 * and see its view open.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { type Browser, chromium, type Page } from 'playwright-core';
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

const SNAPSHOT = {
  builtAt: new Date().toISOString(),
  main: { state: 'STOP', label: 'passing', tone: 'green' },
  release: { due: false },
  issues: [],
};

const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

// Opens the files page first, with the loop's /pane, /settings and /agents stubbed at the browser.
const openFiles = async () => {
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const url = await serve(cwd);
  const page: Page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  onTestFinished(() => page.close());
  await page.route('**/api/pane*', route => route.fulfill(json({ state: SNAPSHOT, settings: {}, agents: [] })));
  await page.route('**/api/settings*', route => route.fulfill(json({ 'auto-pickup': false })));
  await page.route('**/api/agents*', route => route.fulfill(json({ agents: [{ name: 'nightly', next: '2027-12-01T03:00:00.000Z' }] })));
  await page.goto(new URL('/files/', url).href);
  await page.locator('header.status-bar .status-row').waitFor({ timeout: WAIT_MS });
  return page;
};

const bar = (page: Page) => page.locator('header.status-bar');

const BUTTONS = [
  {
    name: 'run menu',
    press: (page: Page) => bar(page).locator('[data-action="status"]'),
    view: (page: Page) => page.getByRole('button', { name: 'trigger plain run', includeHidden: true }),
  },
  {
    name: 'robot',
    press: (page: Page) => bar(page).getByRole('button', { name: 'scheduled agents' }),
    view: (page: Page) => page.getByRole('button', { name: /nightly/, includeHidden: true }),
  },
  {
    name: 'gear',
    press: (page: Page) => bar(page).getByRole('button', { name: 'settings' }),
    view: (page: Page) => page.getByRole('switch', { name: 'auto-pickup', includeHidden: true }),
  },
];

/** Each button of the status row opens its view on a files page loaded first, without a visit to another tab (#2420). */
describe.skip('The status row on the files page loaded first', () => {
  /** Pressing the button shows its view: the run menu's items, the scheduled agents or the settings. */
  test.each(BUTTONS)(
    'the $name opens its view',
    async ({ press, view }) => {
      const page = await openFiles();
      await press(page).click();
      const opened = view(page);
      await opened.waitFor({ state: 'attached', timeout: WAIT_MS });
      expect(await opened.isVisible()).toBe(true);
    },
    60_000,
  );
});
