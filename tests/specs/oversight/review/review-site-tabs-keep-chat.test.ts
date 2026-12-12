/**
 * Switching tabs on the review site leaves the chat as it was (#2224). Each tab used to be a page load, so the chat
 * reconnected, lost its scroll position and dropped a half-typed message. Only the page area changes now, and the URL
 * still names the tab.
 */
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { type Browser, chromium, type Page, type Request } from 'playwright-core';
import { afterAll, beforeAll, expect, onTestFinished, test } from 'vitest';
import { freeReviewPort, serveReview } from '../../../review-server.ts';

const WAIT_MS = 20_000;
const DRAFT = 'a half-typed question';
const SCROLLED = 120;

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
});

const serve = (cwd: string, env: Record<string, string | undefined>) => serveReview(cwd, env);

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

const openSite = async () => {
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, 'README.md'), '# tf\n');
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-q', '-m', 'files');
  git(cwd, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  freeReviewPort(cwd);
  const { log } = await proxyRequests();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('review/review-files', log), GH_TOKEN: 'gho_review' });
  const url = await serve(cwd, env);
  const page: Page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  onTestFinished(() => page.close());
  await page.route('**/api/chat/stream*', route =>
    route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' }, body: longChat() }),
  );
  await page.goto(url);
  return page;
};

// Enough turns to scroll, streamed as tf's loop does. The stream asks the page not to reconnect within the test.
const longChat = () => {
  const turns = Array.from({ length: 80 }, (_, i) => ({ at: 1000 + i, role: i % 2 === 0 ? 'user' : 'assistant', text: `turn ${i}` }));
  const events = turns.map(turn => `event: turn\ndata: ${JSON.stringify(turn)}\n\n`).join('');
  return `retry: 600000\n\n: tf\n\nevent: reset\ndata: {}\n\n${events}`;
};

// A page load drops this mark, and with it the chat's draft and scroll position.
const chatState = (page: Page) =>
  page.evaluate(() => ({
    stayed: (globalThis as { tfStayed?: boolean }).tfStayed === true,
    draft: document.querySelector<HTMLTextAreaElement>('.chat textarea')?.value,
    scroll: document.querySelector('.chat-log')?.scrollTop,
  }));

/**
 * The chat holds a draft and is scrolled up from its end. Clicking each tab, then going back, shows that tab's page
 * under its own URL with no page load, and the chat still holds the same draft at the same scroll position.
 */
test.skip('Switching tabs changes only the page area: the chat keeps its draft and scroll position', async () => {
  const page = await openSite();
  // A scroll near the top asks the loop for earlier turns, and the log lays itself out again with them.
  const earlier = new Set<Request>();
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/api/chat/earlier') {
      earlier.add(request);
    }
  });
  page.on('requestfinished', request => earlier.delete(request));
  page.on('requestfailed', request => earlier.delete(request));
  await page.locator('#reviews').waitFor({ timeout: WAIT_MS });
  await page.locator('.chat textarea').fill(DRAFT);
  await page
    .locator('.chat-log .message')
    .filter({ hasText: /^turn 79$/ })
    .waitFor({ state: 'attached', timeout: WAIT_MS });
  await page.evaluate(scrolled => {
    (document.querySelector('.chat-log') as HTMLElement).scrollTop = scrolled;
    Object.assign(globalThis, { tfStayed: true });
  }, SCROLLED);
  // The log lays itself out again on the frame after a scroll, as it measures the turns it drew, and keeps its top turn
  // in place. Settled is no earlier turns on the way and the same top two frames apart. The chat's state and its end
  // come from that one settled read: a second read can land mid layout and find nothing settled (#3707).
  let snapshot: { before: Awaited<ReturnType<typeof chatState>>; end: number } | undefined;
  const settled = async () => {
    if (earlier.size > 0) {
      return;
    }
    const end = await page.evaluate(async () => {
      const log = document.querySelector('.chat-log') as HTMLElement;
      const top = log.scrollTop;
      await new Promise(resolve => {
        requestAnimationFrame(() => requestAnimationFrame(resolve));
      });
      return log.scrollTop === top ? log.scrollHeight - log.clientHeight : undefined;
    });
    if (end === undefined || earlier.size > 0) {
      return;
    }
    snapshot = { before: await chatState(page), end };
    return snapshot;
  };
  await expect.poll(settled, { timeout: WAIT_MS }).toBeDefined();
  const { before, end } = snapshot ?? { before: await chatState(page), end: 0 };
  expect(before).toEqual({ stayed: true, draft: DRAFT, scroll: expect.any(Number) });
  expect(before.scroll).toBeGreaterThan(0);
  expect(before.scroll).toBeLessThan(end);

  const seen: Record<string, unknown> = {};
  const tabs = page.getByRole('navigation').filter({ has: page.getByRole('link', { name: 'review' }) });
  for (const [name, pathname, content] of [
    ['trains', '/trains/', 'main#trains'],
    ['files', '/files/', '#workbench'],
    ['review', '/', '#reviews'],
  ] as const) {
    await tabs.getByRole('link', { name, exact: true }).click();
    await page.locator(content).waitFor({ timeout: WAIT_MS });
    await page.waitForURL(url => url.pathname === pathname, { timeout: WAIT_MS });
    seen[name] = await chatState(page);
  }
  await page.goBack();
  await page.locator('#workbench').waitFor({ timeout: WAIT_MS });
  seen.back = { ...(await chatState(page)), pathname: new URL(page.url()).pathname };

  expect(seen).toEqual({ trains: before, files: before, review: before, back: { ...before, pathname: '/files/' } });
}, 120_000);
