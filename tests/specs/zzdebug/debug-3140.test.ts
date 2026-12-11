/** Temporary diagnostics for #3140. */
import { type ChildProcess, spawn } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { type Browser, chromium } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from 'vitest';
import { bodyOf, buildBranch, feeder, github, listed, pathOf, repos, runLoop, type Sent, trainRun } from '../merging/train/train-loop.ts';

const WAIT_MS = 30_000;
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
    child.on('exit', code => reject(new Error(`review-server exited ${code}`)));
  });
};

const opened = (sent: Sent[]) =>
  sent.flatMap(request => (request.method === 'POST' && pathOf(request) === '/pulls' ? [[bodyOf(request).head, bodyOf(request).title]] : []));

/** Repeats #3140's flaky spec with diagnostics. */
describe('debug 3140', () => {
  /** One try. */
  test.each(Array.from({ length: 8 }, (_, i) => i))(
    'try %i',
    async () => {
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
      const log: string[] = [];
      const t0 = Date.now();
      const note = (s: string) => {
        log.push(`${Date.now() - t0}ms ${s}`);
      };
      page.on('console', m => note(`console ${m.text()}`));
      page.on('request', r => {
        if (r.url().includes('/api/train')) {
          note(`request ${r.method()} ${r.url()}`);
        }
      });
      page.on('response', r => {
        if (r.url().includes('/api/train')) {
          note(`response ${r.status()} ${r.url()}`);
        }
      });
      await page.goto(url);
      await page.evaluate(() => {
        const w = globalThis as unknown as { tfEvents: string[] };
        w.tfEvents = [];
        for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
          document.addEventListener(
            type,
            e => {
              const t = e.target as Element;
              w.tfEvents.push(`${type} ${t.tagName}.${t.className} connected=${t.isConnected} disabled=${(t as HTMLButtonElement).disabled}`);
            },
            true,
          );
        }
      });
      await page.locator('nav.pages').getByRole('link', { name: 'system', exact: true }).click();
      await page.locator('section.lane[data-branch="train"]').waitFor({ timeout: WAIT_MS });
      await expect.poll(() => loop.ticks(), { timeout: WAIT_MS }).toBeGreaterThanOrEqual(2);
      const button = page.getByRole('button', { name: 'Start a train now' });
      await expect.poll(() => button.isEnabled(), { timeout: WAIT_MS }).toBe(true);
      await button.hover();
      note(`box before down ${JSON.stringify(await button.boundingBox())}`);
      await page.mouse.down();
      fixture.listPulls([...open, { ...feeder(15, heads[15] ?? ''), conflicting: true }]);
      await page.locator('section.apart li.cell[data-pull="15"]').waitFor({ timeout: WAIT_MS });
      note(`box before up ${JSON.stringify(await button.boundingBox())} enabled=${await button.isEnabled()}`);
      await page.mouse.up();
      note('up');
      try {
        await expect.poll(() => opened(loop.sent()), { timeout: WAIT_MS }).toEqual([['train-2', 'Train 2']]);
      } catch (error) {
        const ev = await page.evaluate(() => (globalThis as unknown as { tfEvents: string[] }).tfEvents);
        const html = await page.locator('.board').innerHTML();
        const out = loop.output();
        const one = (text: string) => text.replace(/\n/g, ' ¦ ');
        const sent = loop
          .sent()
          .map(s => `${s.method} ${pathOf(s)}`)
          .filter(s => !s.startsWith('GET'))
          .join(', ');
        const lines = out.split('\n').filter(line => !/^tick: (?:system|issue)/.test(line));
        throw new Error(
          [
            `LOG ${one(log.join('\n'))}`,
            `EVENTS ${one(ev.join('\n'))}`,
            `SENT ${sent}`,
            `OUT ${one(lines.slice(-60).join('\n')).slice(-6000)}`,
            `HTML ${html.replace(/<[^>]*title="[^"]*"/g, '<').slice(0, 2500)}`,
            String(error).slice(0, 100),
          ].join('\n'),
          { cause: error },
        );
      }
    },
    120_000,
  );
});
