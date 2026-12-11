/**
 * The system tab's "Start a train now" button starts a train at once for the pull requests waiting behind one in
 * flight, without the 30 minutes tf waits on its own (#2732, #2217, #2618). The click only asks tf's loop through the
 * review site's /api; the train is built the way tf builds any other. Driven through the review site, `tf run` and a
 * local origin with fixture GitHub.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from 'vitest';
import { bodyOf, buildBranch, contains, feeder, github, listed, pathOf, repos, runLoop, type Sent, trainRun } from '../../merging/train/train-loop.ts';

const WAIT_MS = 30_000;

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
});

const serveOnce = (cwd: string, env: Record<string, string | undefined>) => {
  const child: ChildProcess = spawn(cli[0], [...cli.slice(1), 'review-server'], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  onTestFinished(() => {
    child.kill('SIGKILL');
  });
  return new Promise<{ url: string; child: ChildProcess }>((resolve, reject) => {
    let out = '';
    child.stdout?.on('data', chunk => {
      out += String(chunk);
      if (out.includes('\n')) {
        resolve({ url: out.split('\n')[0] ?? '', child });
      }
    });
    child.on('exit', code => reject(new Error(`review-server exited ${code} before printing a URL`)));
  });
};

// A review server started before the loop answers prints its URL without the loop's key, and a page opened from it
// may not write, so the click was turned away (#3140). Start one once the loop answers.
const serve = async (cwd: string, env: Record<string, string | undefined>) => {
  const deadline = Date.now() + WAIT_MS;
  let { url, child } = await serveOnce(cwd, env);
  while (!url.includes('/k/') && Date.now() < deadline) {
    child.kill('SIGKILL');
    await delay(250);
    ({ url, child } = await serveOnce(cwd, env));
  }
  return url;
};

// The head and title of each pull request tf opened.
const opened = (sent: Sent[]) =>
  sent.flatMap(request => (request.method === 'POST' && pathOf(request) === '/pulls' ? [[bodyOf(request).head, bodyOf(request).title]] : []));

// The pointer events the page saw, from the press on.
const WATCH_POINTER = `(() => {
  globalThis.pointerSeen = [];
  for (const type of ['pointerdown', 'pointerup', 'click']) {
    document.addEventListener(type, event => globalThis.pointerSeen.push(type + ' ' + event.target.tagName.toLowerCase() + '.' + event.target.className), true);
  }
})()`;

// Where a click that started no train was lost: on the page, on the way to the loop, or in the loop (#3104). The spec
// failed only in full-suite runs, whose log held nothing past its assertion.
const noTrain = async (page: Page, loop: Awaited<ReturnType<typeof runLoop>>, asks: string[], boxes: string[]) => {
  const pointer = await page.evaluate('globalThis.pointerSeen').catch(() => []);
  const ask = page.locator('.ask-train');
  const button = await Promise.all([ask.textContent({ timeout: 1000 }), ask.getByRole('button').isDisabled({ timeout: 1000 })]).then(
    ([text, disabled]) => `${text}${disabled ? ' (disabled)' : ''}`,
    () => '(none)',
  );
  const read = (request: Sent) =>
    request.method === 'GET' ||
    (pathOf(request) === '/graphql' &&
      !String(bodyOf(request).query ?? '')
        .trimStart()
        .startsWith('mutation'));
  const writes = loop.sent().flatMap(request => (read(request) ? [] : [`${request.method} ${pathOf(request)}`]));
  return [
    `button box at press, at release: ${boxes.join(' | ')}`,
    `pointer events: ${(pointer as string[]).join(', ') || 'none'}`,
    `start-train answers: ${asks.join(', ') || 'none'}`,
    `button now: ${button}`,
    `GitHub writes: ${writes.join(', ') || 'none'}`,
  ].join('\n');
};

// What the tab and the loop showed, so a miss on CI says whether the click, the ask or the train went missing (#3110).
// The deciding facts come first, on one line: a failure's message reaches its issue cut to its first lines (#3168).
interface Marked {
  pressedHere?: boolean;
  clicked?: string[];
}
const markPage = (page: Page) =>
  page.evaluate(() => {
    const marked = globalThis as Marked;
    marked.pressedHere = true;
    marked.clicked = [];
    document.addEventListener(
      'click',
      event => {
        const target = event.target as Element;
        marked.clicked?.push(`${target.tagName.toLowerCase()}.${target.className}`);
      },
      true,
    );
  });

const watchAsks = (page: Page) => {
  const asks: string[] = [];
  page.on('response', response => {
    if (response.url().includes('/api/train/start')) {
      asks.push(String(response.status()));
    }
  });
  page.on('requestfailed', request => {
    if (request.url().includes('/api/train/start')) {
      asks.push(`failed: ${request.failure()?.errorText}`);
    }
  });
  return asks;
};

const showed = async (page: Page, loop: Awaited<ReturnType<typeof runLoop>>, asks: string[]) => {
  const { same, clicked } = await page
    .evaluate(() => ({ same: (globalThis as Marked).pressedHere === true, clicked: (globalThis as Marked).clicked ?? [] }))
    .catch(() => ({ same: false, clicked: [] as string[] }));
  const ask = page.locator('.ask-train');
  const disabled = await page
    .locator('button.start-train')
    .isDisabled({ timeout: 1000 })
    .catch(() => 'missing');
  const why = await ask
    .locator('.why')
    .allInnerTexts()
    .catch(() => []);
  const said = loop
    .output()
    .split('\n')
    .filter(line => line.startsWith('tf:') && !line.includes('no fixture for'));
  const queue = await page
    .locator('section.apart')
    .innerHTML({ timeout: 1000 })
    .catch(() => 'no queue');
  const sent = loop
    .sent()
    .map(request => `${request.method} ${pathOf(request)}`)
    .join('\n');
  const facts = [
    `page pressed still loaded: ${same}`,
    `clicks: ${clicked.join(', ') || 'none'}`,
    `asks answered: ${asks.join(', ') || 'none'}`,
    `button disabled: ${disabled}`,
    `why: ${why.join(' ') || 'none'}`,
    `tf said: ${said.join(' | ') || 'nothing'}`,
  ];
  return `${facts.join('; ')}\nqueue: ${queue}\nrequests:\n${sent}\nloop:\n${loop.output().slice(-4000)}`;
};

/** Kevin, #2732: "We need a manual way to launch a new train." */
describe('The system tab under merge = train', () => {
  /**
   * #12 rides a train in flight, and #13 and #14 came after it, minutes ago, so tf would wait before starting another.
   * The button starts it at once, as `train-2` on main, holding both and not #12.
   */
  test('With a train in flight and two pull requests waiting under 30 minutes, Start a train now starts a second train holding both', async () => {
    const { origin, author, checkout, heads } = repos([12, 13, 14]);
    appendFileSync(path.join(checkout, '.twilightfactory.toml'), '\n[review.server]\nport = 0\n');
    const train = buildBranch(author, 'train', [12], heads);
    const fixture = github([...[12, 13, 14].map(number => feeder(number, heads[number] ?? '')), { number: 40, ref: 'train', sha: train, autoMerge: true }]);
    fixture.runs(train, trainRun(9, train, null, 'in_progress'));
    fixture.write('pulls.json', listed({ number: 41, ref: 'train-2', sha: '' }));
    const loop = await runLoop(checkout, fixture.dir);
    const url = await serve(checkout, loop.env);
    const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
    onTestFinished(() => page.close());
    await page.goto(url);
    await page.locator('nav.pages').getByRole('link', { name: 'system', exact: true }).click();
    await page.locator('section.lane[data-branch="train"]').waitFor({ timeout: WAIT_MS });
    await expect.poll(() => loop.ticks(), { timeout: WAIT_MS }).toBeGreaterThanOrEqual(2);
    expect(opened(loop.sent())).toEqual([]);

    const button = page.getByRole('button', { name: 'Start a train now' });
    await expect.poll(() => button.count(), { timeout: WAIT_MS }).toBe(1);
    await expect.poll(() => button.isEnabled(), { timeout: WAIT_MS }).toBe(true);
    await button.click();

    await expect.poll(() => opened(loop.sent()), { timeout: WAIT_MS }).toEqual([['train-2', 'Train 2']]);
    expect([12, 13, 14].map(number => contains(origin, heads[number] ?? '', 'refs/heads/train-2'))).toEqual([false, true, true]);
  }, 120_000);

  /**
   * The review server can start before tf's loop answers, as on a fresh boot or a loop restart. The address it prints
   * must still let the page write: one printed without the loop's key left every write a 403, and Start a train now
   * did nothing (#3147, #3104, #3110).
   */
  test('A review server started before the loop still starts a train when Start a train now is clicked', async () => {
    const { checkout, author, heads } = repos([12, 13, 14]);
    appendFileSync(path.join(checkout, '.twilightfactory.toml'), '\n[review.server]\nport = 0\n');
    const train = buildBranch(author, 'train', [12], heads);
    const fixture = github([...[12, 13, 14].map(number => feeder(number, heads[number] ?? '')), { number: 40, ref: 'train', sha: train, autoMerge: true }]);
    fixture.runs(train, trainRun(9, train, null, 'in_progress'));
    fixture.write('pulls.json', listed({ number: 41, ref: 'train-2', sha: '' }));
    const runtime = runtimeDir();
    const url = await serve(checkout, { ...process.env, XDG_RUNTIME_DIR: runtime });
    const loop = await runLoop(checkout, fixture.dir, { runtime });
    const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
    onTestFinished(() => page.close());
    const asks = watchAsks(page);
    await page.goto(url);
    await page.locator('nav.pages').getByRole('link', { name: 'system', exact: true }).click();
    await page.locator('section.lane[data-branch="train"]').waitFor({ timeout: WAIT_MS });
    await expect.poll(() => loop.ticks(), { timeout: WAIT_MS }).toBeGreaterThanOrEqual(2);
    const button = page.getByRole('button', { name: 'Start a train now' });
    await expect.poll(() => button.isEnabled(), { timeout: WAIT_MS }).toBe(true);
    await button.click();

    await expect
      .poll(() => opened(loop.sent()), { timeout: WAIT_MS })
      .toEqual([['train-2', 'Train 2']])
      .catch(() => undefined);
    expect(opened(loop.sent()), await showed(page, loop, asks)).toEqual([['train-2', 'Train 2']]);
  }, 120_000);

  /**
   * A click is a press and a release. The tab redraws whenever what it shows changes, here because #15 opened, and a
   * redraw that replaced the button between the two lost the click: no train started, and the spec above failed on
   * trains whose pull requests never touched the tab (#3017). It kept failing full-suite runs after that, so a failure
   * says where the click was lost: the pointer, the ask or the loop (#3104).
   */
  test('A redraw between pressing and releasing Start a train now still starts the train', async () => {
    const { checkout, author, heads } = repos([12, 13, 14, 15]);
    appendFileSync(path.join(checkout, '.twilightfactory.toml'), '\n[review.server]\nport = 0\n');
    const train = buildBranch(author, 'train', [12], heads);
    const open = [...[12, 13, 14].map(number => feeder(number, heads[number] ?? '')), { number: 40, ref: 'train', sha: train, autoMerge: true }];
    const fixture = github(open);
    fixture.runs(train, trainRun(9, train, null, 'in_progress'));
    fixture.write('pulls.json', listed({ number: 41, ref: 'train-2', sha: '' }));
    const loop = await runLoop(checkout, fixture.dir);
    const url = await serve(checkout, loop.env);
    const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
    onTestFinished(() => page.close());
    const asks = watchAsks(page);
    await page.goto(url);
    await page.locator('nav.pages').getByRole('link', { name: 'system', exact: true }).click();
    await page.locator('section.lane[data-branch="train"]').waitFor({ timeout: WAIT_MS });
    await expect.poll(() => loop.ticks(), { timeout: WAIT_MS }).toBeGreaterThanOrEqual(2);
    const button = page.getByRole('button', { name: 'Start a train now' });
    await expect.poll(() => button.isEnabled(), { timeout: WAIT_MS }).toBe(true);

    await page.evaluate(WATCH_POINTER);
    const boxes: string[] = [];
    const box = async () => {
      boxes.push(JSON.stringify(await button.boundingBox()));
    };
    await markPage(page);

    await button.hover();
    await box();
    await page.mouse.down();
    fixture.listPulls([...open, { ...feeder(15, heads[15] ?? ''), conflicting: true }]);
    await page.locator('section.apart li.cell[data-pull="15"]').waitFor({ timeout: WAIT_MS });
    await box();
    await page.mouse.up();

    await expect
      .poll(() => opened(loop.sent()), { timeout: WAIT_MS })
      .toEqual([['train-2', 'Train 2']])
      .catch(() => undefined);
    expect(opened(loop.sent()), `${await showed(page, loop, asks)}\n${await noTrain(page, loop, asks, boxes)}`).toEqual([['train-2', 'Train 2']]);
  }, 120_000);
});
