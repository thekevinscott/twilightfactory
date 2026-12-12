/**
 * The review site's issue board (#2689) slides a card from its old column to its new one when an issue moves on, such
 * as from Queued to an agent working, so the eye can follow it instead of finding it gone (#2878).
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

const snapshot = (nineStatus: string) => ({
  builtAt: new Date().toISOString(),
  main: { state: 'STOP' },
  issues: [
    { number: 9, title: 'Moves on', state: 'open', status: nineStatus },
    { number: 8, title: 'Stays put', state: 'open', status: 'UNCLAIMED' },
  ],
  iceboxed: [],
});

/** A card that changes column slides there from where it was. */
describe.skip('Cards moving on the issue board', () => {
  /**
   * #9 waits, then the next poll has an agent on it. The moment its card shows in the agent column, a slide is under
   * way that starts at its old place, to the left in the Queued column.
   */
  test('A card that moves from Queued to Agent working slides from its old column', async () => {
    const cwd = gitRepo();
    writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
    const url = await serve(cwd);
    const page: Page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
    onTestFinished(() => page.close());
    let state = snapshot('UNCLAIMED');
    await page.route('**/api/pane*', route =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ state, settings: {}, agents: [] }) }),
    );
    await page.route('**/api/system*', route =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ lanes: [], apart: [] }) }),
    );
    await page.goto(new URL('mod/', url).href);
    const pane = page.locator('section.pane[aria-label="tf"] .mod-pane');
    await pane.locator('.issue-row[data-number="9"]').waitFor({ timeout: WAIT_MS });
    await pane.locator('button[data-layout="board"]').click();
    await pane.locator('.board-column[data-column="queued"] .board-card[data-card="9"]').waitFor({ timeout: WAIT_MS });

    state = snapshot('WORKING');
    const slide = await page.waitForFunction(
      () => {
        const card = document.querySelector<HTMLElement>('.mod-pane .board-column[data-column="working"] .board-card[data-card="9"]');
        if (!card) {
          return;
        }
        const moving = card.getAnimations().find(each => each.effect instanceof KeyframeEffect && each.effect.getKeyframes().some(frame => frame.transform));
        if (!moving) {
          return 'no slide';
        }
        const from = String((moving.effect as KeyframeEffect).getKeyframes()[0]?.transform ?? '');
        return Number.parseFloat(from.match(/translate\(\s*(?<x>-?[\d.]+)px/)?.groups?.x ?? 'NaN');
      },
      undefined,
      { polling: 'raf', timeout: WAIT_MS },
    );
    expect(await slide.jsonValue()).toBeTypeOf('number');
    expect(await slide.jsonValue()).toBeLessThan(0);
  }, 60_000);
});
