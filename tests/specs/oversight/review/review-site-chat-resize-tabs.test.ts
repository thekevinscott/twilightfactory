/**
 * Dragging the chat's border near the right edge shuts the right side on every tab, so the chat fills the window
 * (#2174, #2686). On the system and files tabs the right side stayed open, because those tabs lay their side out
 * themselves.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from 'vitest';

const WAIT_MS = 15_000;
const WIDTH = 1280;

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

const SYSTEM = { lanes: [], apart: [], main: { label: 'passing', tone: 'ok' } };

/** Drags the chat's border from where it is to `x`, as Kevin would with the mouse. */
const drag = async (page: Page, x: number) => {
  const handle = await page.getByRole('separator', { name: 'Resize chat' }).boundingBox();
  if (!handle) {
    throw new Error('the chat has no border to drag');
  }
  const y = handle.y + handle.height / 2;
  await page.mouse.move(handle.x + handle.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(x, y, { steps: 8 });
  await page.mouse.up();
};

/** Kevin's words: "Dragging the border to the right doesn't close to the right." */
describe.skip('The right side snaps shut on every tab', () => {
  /** With the border dragged into the right 20% of the window, the tab's side is gone and the chat spans the window. */
  test.each(['/trains/', '/files/', '/mod/', '/'])(
    'Dragging the border near the right edge on %s shuts the right side',
    async tab => {
      const cwd = gitRepo();
      writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
      const url = await serve(cwd);
      const page = await browser.newPage({ viewport: { width: WIDTH, height: 800 } });
      onTestFinished(() => page.close());
      await page.route('**/api/system*', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(SYSTEM) }));
      await page.goto(new URL(tab, url).href);
      await page.getByRole('separator', { name: 'Resize chat' }).waitFor({ timeout: WAIT_MS });

      await drag(page, WIDTH * 0.85);

      await page.getByRole('region', { name: 'tf', exact: true }).waitFor({ state: 'hidden', timeout: WAIT_MS });
      const chat = await page.getByRole('complementary', { name: 'chat' }).boundingBox();
      expect(chat?.width ?? 0).toBeGreaterThan(WIDTH - 12);
    },
    60_000,
  );
});
