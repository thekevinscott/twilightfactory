/**
 * The review site's status row sits above the tabs, and its controls never change which tab shows (#2735). Opening the
 * scheduled agents dropdown on the system tab used to switch the page back to the mod tab.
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

// Opens the system tab, with the loop's /pane and /agents stubbed at the browser.
const openSystem = async () => {
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const url = await serve(cwd);
  const page: Page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  onTestFinished(() => page.close());
  await page.route('**/api/pane*', route => route.fulfill(json({ state: SNAPSHOT, settings: {}, agents: [] })));
  await page.route('**/api/agents/run*', route => route.fulfill(json({ message: 'nightly runs on the next tick' })));
  await page.route('**/api/agents', route => route.fulfill(json({ agents: [{ name: 'nightly', next: '2027-12-01T03:00:00.000Z', active: true }] })));
  await page.goto(new URL('/mod/', url).href);
  await page.locator('header.status-bar .status-row').waitFor({ timeout: WAIT_MS });
  await page.locator('nav.pages').getByRole('link', { name: 'trains', exact: true }).click();
  await page.locator('.tab[data-tab="trains"]').waitFor({ state: 'visible', timeout: WAIT_MS });
  return page;
};

const shownTab = (page: Page) => page.locator('nav.pages a[aria-current="page"]').getAttribute('data-tab');

/** The header's controls act above the tabs and leave the shown tab alone (#2735). */
describe.skip('The status row on the system tab', () => {
  /** Opening the agents dropdown and picking an agent keeps the system tab, its URL and its content showing. */
  test('Opening the agents dropdown and picking an agent stays on system', async () => {
    const page = await openSystem();
    page.on('dialog', dialog => void dialog.accept());
    await page.locator('header.status-bar').getByRole('button', { name: 'scheduled agents' }).click();
    const agent = page.getByRole('button', { name: /nightly/ });
    await agent.waitFor({ state: 'visible', timeout: WAIT_MS });
    expect(await shownTab(page)).toBe('trains');
    await agent.click();
    expect(await shownTab(page)).toBe('trains');
    expect(new URL(page.url()).pathname).toBe('/trains/');
    expect(await page.locator('.tab[data-tab="trains"]').isVisible()).toBe(true);
    expect(await page.locator('.tab[data-tab="mod"]').isVisible()).toBe(false);
  }, 60_000);
});
