/**
 * The gear at the top right of the review site opens the settings panel as a dropdown that floats over the page, so
 * the tab's content under it stays where it was (#2622). A click outside the panel or Escape closes it.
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
  main: { state: 'STOP' },
  issues: [
    { number: 7, title: 'Needs a blocker', state: 'open', status: 'UNCLAIMED', blocked: true, blockedBy: [3] },
    { number: 3, title: 'The blocker', state: 'open', status: 'PR', pullRequests: [30] },
  ],
};

const SETTINGS = { 'auto-pickup': false, model: 'opus', review: true };

// The loop is stubbed at the browser, so the page reads exactly this snapshot and these settings.
const openGraph = async () => {
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const url = await serve(cwd);
  const page: Page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  onTestFinished(() => page.close());
  await page.route('**/api/pane*', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ state: SNAPSHOT, settings: SETTINGS, agents: [] }) }),
  );
  await page.route('**/api/settings*', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(SETTINGS) }));
  await page.goto(new URL('mod/', url).href);
  const pane = page.locator('section.pane[aria-label="tf"] .mod-pane');
  await pane.getByRole('button', { name: 'graph', exact: true }).click();
  await pane.locator('.node[data-node="7"]').waitFor({ timeout: WAIT_MS });
  return page;
};

const boxOf = async (page: Page, selector: string) => {
  const box = await page.locator(selector).boundingBox();
  if (!box) {
    throw new Error(`${selector} has no box`);
  }
  return box;
};

const GRAPH = '.mod-pane .pane-graph';
const PANEL = '.mod-pane .pane-popover';

const openSettings = async (page: Page) => {
  await page.locator('header.status-bar').getByRole('button', { name: 'settings' }).click();
  await page.locator(PANEL).getByRole('switch', { name: 'auto-pickup' }).waitFor({ timeout: WAIT_MS });
};

/** The settings panel hangs from the gear over the page, as a dropdown does, rather than taking room in the tab. */
describe('The settings panel opens as an overlay', () => {
  /** Opening the panel leaves the graph where it was, and the panel's box lies over the graph's. */
  test('The graph keeps its top edge while the settings panel is open, and the panel overlaps it', async () => {
    const page = await openGraph();
    const closed = await boxOf(page, GRAPH);
    await openSettings(page);
    const opened = await boxOf(page, GRAPH);
    const panel = await boxOf(page, PANEL);
    expect(opened.y).toBe(closed.y);
    expect(panel.y + panel.height).toBeGreaterThan(opened.y);
    expect(panel.x).toBeLessThan(opened.x + opened.width);
    expect(panel.x + panel.width).toBeGreaterThan(opened.x);
  }, 60_000);

  /** A click anywhere off the panel closes it, as a dropdown closes, and so does Escape. */
  test('A click outside the settings panel or Escape closes it', async () => {
    const page = await openGraph();
    await openSettings(page);
    const graph = await boxOf(page, GRAPH);
    await page.mouse.click(graph.x + 20, graph.y + graph.height - 20);
    await page.locator(PANEL).waitFor({ state: 'hidden', timeout: WAIT_MS });

    await openSettings(page);
    await page.keyboard.press('Escape');
    await page.locator(PANEL).waitFor({ state: 'hidden', timeout: WAIT_MS });
  }, 60_000);
});
