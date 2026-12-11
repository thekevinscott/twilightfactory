/**
 * The review site's mod pane opens its settings and scheduled-agents views from its status row, as the mod opens them
 * (#2108, moved off a page of their own by #2117). The status row sits in the page's top row (#2181). Their toggles act through tf's loop as the mod's do: a setting flips
 * in `.twilightfactory/state.json`, and asking a scheduled agent to run now clears its `due`, so the loop starts it on its
 * next tick.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type Browser, chromium } from 'playwright-core';
import { afterAll, beforeAll, expect, onTestFinished, test } from 'vitest';

const WAIT_MS = 20_000;

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
});

const serve = (cwd: string, env: Record<string, string | undefined>) => {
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

const STATE_FILE = '.worktrees/agent-nightly/.state/scheduled/agent.json';

// A checkout with one scheduled agent that ran already and is due again next year.
const setUp = () => {
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  mkdirSync(path.join(cwd, 'agents', 'nightly'), { recursive: true });
  writeFileSync(path.join(cwd, 'agents', 'nightly', 'agent.json'), JSON.stringify({ name: 'nightly', cron: '0 3 * * *' }));
  mkdirSync(path.dirname(path.join(cwd, STATE_FILE)), { recursive: true });
  writeFileSync(path.join(cwd, STATE_FILE), JSON.stringify({ state: 'complete', tries: 1, due: '2027-12-01T03:00:00.000Z' }));
  return cwd;
};

const readJson = (file: string) => {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  } catch {
    return {};
  }
};

const until = async (check: () => boolean) => {
  const end = Date.now() + WAIT_MS;
  while (!check() && Date.now() < end) {
    await new Promise(resolve => {
      setTimeout(resolve, 100);
    });
  }
  return check();
};

/**
 * The status row's settings button lists auto-pickup as a switch that writes through the loop, and its robot lists the
 * scheduled agent with its next run in UTC and, once confirmed, marks it to run on the loop's next tick. There is no
 * separate pane page, since the mod has none (#2117). The pane is the right column's `mod` tab (#2182).
 */
test("The mod pane's settings and scheduled views open from its status row and act through tf's loop", async () => {
  const cwd = setUp();
  const { log } = await proxyRequests();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('review/review-files', log), GH_TOKEN: 'gho_review' });
  const url = await serve(cwd, env);
  const page = await browser.newPage();
  onTestFinished(() => page.close());
  await page.goto(url);

  expect(await page.locator('nav.pages a').allInnerTexts()).toEqual(['mod', 'review', 'files', 'system', 'analytics']);
  await page.locator('nav.pages').getByRole('link', { name: 'mod', exact: true }).click();
  const pane = page.locator('section.pane[aria-label="tf"] .mod-pane');
  const status = page.locator('header.status-bar .status-row');
  const dropdown = page.locator('header.status-bar .pane-popover');

  await status.getByRole('button', { name: 'settings' }).click();
  const autoPickup = dropdown.getByRole('switch', { name: 'auto-pickup' });
  await autoPickup.waitFor({ timeout: WAIT_MS });
  expect(await autoPickup.getAttribute('aria-checked')).toBe('false');
  await autoPickup.click();
  await dropdown.getByRole('switch', { name: 'auto-pickup', checked: true }).waitFor({ timeout: WAIT_MS });
  expect(readJson(path.join(cwd, '.twilightfactory', 'state.json'))['auto-pickup']).toBe(true);

  await status.getByRole('button', { name: 'scheduled agents' }).click();
  const row = dropdown.locator('.scheduled-agent', { hasText: 'nightly' });
  await row.waitFor({ timeout: WAIT_MS });
  expect(await row.locator('.next').textContent()).toMatch(/^\d{4}-\d{2}-\d{2} 03:00 UTC$/);

  const asked: string[] = [];
  page.on('dialog', dialog => {
    asked.push(dialog.message());
    void dialog.accept();
  });
  await row.click();
  await pane.getByText("nightly runs on tf's next tick").waitFor({ timeout: WAIT_MS });
  expect(asked).toEqual(['Run nightly now?']);
  expect(await until(() => !('due' in readJson(path.join(cwd, STATE_FILE))))).toBe(true);
  expect(readJson(path.join(cwd, STATE_FILE)).state).toBe('complete');
}, 90_000);
