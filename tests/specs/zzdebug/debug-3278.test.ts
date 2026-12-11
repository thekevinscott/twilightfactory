/** Temporary: times the nesting spec's page load under load on Actions (#3278). */
import { type ChildProcess, spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { type Browser, chromium } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from 'vitest';

let browser: Browser;
let workers: Worker[] = [];
beforeAll(async () => {
  browser = await chromium.launch();
  workers = [1, 2, 3].map(() => new Worker('for(;;){}', { eval: true }));
});
afterAll(async () => {
  await browser?.close();
  for (const w of workers) {
    await w.terminate();
  }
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
    child.on('exit', code => reject(new Error(`review-server exited ${code}`)));
  });
};

const one = async (github: boolean) => {
  let cwd: string;
  if (github) {
    cwd = gitRepo();
  } else {
    cwd = mkdtempSync(path.join(tmpdir(), 'tf-plain-'));
  }
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const t0 = Date.now();
  const url = await serve(cwd);
  const printed = Date.now() - t0;
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  onTestFinished(() => page.close());
  const log: string[] = [];
  const t1 = Date.now();
  page.on('request', r => {
    log.push(`${Date.now() - t1} > ${r.url().replace(url, '/').slice(-60)}`);
  });
  page.on('requestfinished', r => {
    log.push(`${Date.now() - t1} < ${r.url().replace(url, '/').slice(-60)}`);
  });
  page.on('requestfailed', r => {
    log.push(`${Date.now() - t1} X ${r.url().replace(url, '/').slice(-60)} ${r.failure()?.errorText}`);
  });
  page.on('console', m => {
    log.push(`${Date.now() - t1} console ${m.text().slice(0, 200)}`);
  });
  page.on('pageerror', e => {
    log.push(`${Date.now() - t1} pageerror ${e.message.slice(0, 200)}`);
  });
  await page.route('**/api/pane*', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ state: { issues: [] }, settings: {}, agents: [] }) }),
  );
  const read = page.waitForResponse('**/api/pane*', { timeout: 30_000 }).then(
    () => Date.now() - t1,
    () => -1,
  );
  await page.goto(new URL('mod/', url).href, { timeout: 30_000 }).catch(() => undefined);
  const pane = await read;
  return { github, printed, pane, log };
};

/** Times page loads. */
describe('debug 3278', () => {
  /** Mixed servers at once. */
  test.each(Array.from({ length: 4 }, (_, i) => i))(
    'round %i',
    async () => {
      const results = await Promise.all(Array.from({ length: 6 }, (_, j) => one(j % 2 === 0)));
      const summary = results.map(({ github, printed, pane }) => `${github ? 'gh' : 'plain'} printed ${printed} pane ${pane}`);
      const slow = results.filter(({ pane }) => pane < 0 || pane > 3000).flatMap(({ log }) => ['---'].concat(log));
      expect([...summary, ...slow].join('\n')).toBe('');
    },
    120_000,
  );
});
