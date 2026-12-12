/**
 * The line under "Start a train now" says why the button can't start one, from the same queued circles the tab draws
 * beside it (#3316). It said "No pull request is waiting for a train." while held and conflicting pull requests sat
 * right under it, because it counted only the waiting ones. Driven through the review site with a fixture `/api/system`.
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
    pull(2731, 'held off the train'),
    pull(2476, 'held off the train'),
    pull(3190, 'held off the train'),
    pull(3218, 'conflicts with main'),
    pull(3216, 'conflicts with main'),
  ],
};

/** Kevin, #3316: "This is obviously false. This should be an impossible state." */
describe.skip('Start a train now with no pull request it can pick', () => {
  /**
   * Three held and two conflicting pull requests sit in the queue, none waiting. The button is off, and its line names
   * how many are held and how many conflict instead of saying none is waiting.
   */
  test('With only held and conflicting pull requests queued, the line names them and never says none is waiting', async () => {
    const cwd = gitRepo();
    writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
    const url = await serve(cwd);
    const page: Page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, reducedMotion: 'reduce' });
    onTestFinished(() => page.close());
    await page.route('**/api/system*', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(SYSTEM) }));
    await page.goto(new URL('/trains/', url).href);
    await page.locator('section.apart li.cell[data-pull="3216"]').waitFor({ timeout: WAIT_MS });

    const button = page.getByRole('button', { name: 'Start a train now' });
    expect(await button.isDisabled()).toBe(true);
    const line = ((await page.locator('.ask-train .why').textContent()) ?? '').trim();
    expect(line).not.toMatch(/no pull request is waiting/i);
    expect(line).toMatch(/\b3 held\b/);
    expect(line).toMatch(/\b2 conflict/);
  }, 60_000);
});
