/**
 * A queued pull request that can't be picked for a new train says why on its circle, in a word Kevin can read without
 * hovering (#3226). Only one waiting for the next train can be picked (#2872); before this, the others looked the same
 * and gave no sign why a pick or a drag skipped them. Driven through the review site with a fixture `/api/system`.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from 'vitest';

const WAIT_MS = 15_000;
const REPO = 'https://github.com/thekevinscott/twilightfactory';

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

const pull = (number: number, reason: string) => ({ number, title: `Pull request ${number}`, url: `${REPO}/pull/${number}`, reason });

const SYSTEM = {
  lanes: [],
  apart: [
    pull(13, 'waiting for the next train'),
    pull(14, 'conflicts with main'),
    pull(15, 'held off the train'),
    pull(16, 'a draft'),
    pull(17, 'into release'),
    pull(18, 'left out of the last build'),
  ],
};

const UNPICKABLE = [
  [14, 'conflicts'],
  [15, 'held'],
  [16, 'draft'],
  [17, 'not main'],
  [18, 'left out'],
] as const;

/** Kevin, #3226: "I could only select some of the prs." */
describe.skip('A queued pull request the tab cannot pick for a train', () => {
  /**
   * Each circle that can't be picked shows a short visible word for why, inside the circle. The one waiting for the next
   * train, which can be picked, shows none.
   */
  test('Each circle that cannot be picked says why on the circle, and a waiting one says nothing', async () => {
    const cwd = gitRepo();
    writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
    const url = await serve(cwd);
    const page: Page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, reducedMotion: 'reduce' });
    onTestFinished(() => page.close());
    await page.route('**/api/system*', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(SYSTEM) }));
    await page.goto(new URL('/trains/', url).href);
    await page.locator('section.apart li.cell[data-pull="18"]').waitFor({ timeout: WAIT_MS });

    const shown = await page.locator('section.apart li.cell').evaluateAll(cells =>
      cells.map(cell => {
        const circle = cell.getBoundingClientRect();
        const words = [...cell.querySelectorAll('*')]
          .filter(each => each.children.length === 0)
          .filter(each => {
            const box = each.getBoundingClientRect();
            const style = getComputedStyle(each);
            const clipped = style.clipPath !== 'none' && style.clipPath !== '';
            return !clipped && box.width > 8 && box.height > 4 && box.left >= circle.left - 1 && box.right <= circle.right + 1;
          })
          .map(each => each.textContent?.trim() ?? '');
        return [Number((cell as HTMLElement).dataset.pull), words] as const;
      }),
    );
    const said = new Map(shown);
    for (const [number, why] of UNPICKABLE) {
      expect(said.get(number), `#${number}`).toContain(why);
    }
    expect(said.get(13)).toEqual(['#13']);
  }, 60_000);
});
