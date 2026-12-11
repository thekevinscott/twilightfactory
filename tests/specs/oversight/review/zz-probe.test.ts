/**
 * The system tab's "Start a train now" button starts a train at once for the pull requests waiting behind one in
 * flight, without the 30 minutes tf waits on its own (#2732, #2217, #2618). The click only asks tf's loop through the
 * review site's /api; the train is built the way tf builds any other. Driven through the review site, `tf run` and a
 * local origin with fixture GitHub.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { appendFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type Browser, chromium } from 'playwright-core';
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

// The head and title of each pull request tf opened.
const opened = (sent: Sent[]) =>
  sent.flatMap(request => (request.method === 'POST' && pathOf(request) === '/pulls' ? [[bodyOf(request).head, bodyOf(request).title]] : []));

describe('probe', () => {
  test.each(Array.from({length: Number(process.env.REPS ?? 4)}, (_, i) => i))('probe %i', async () => {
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
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: Number(process.env.THROTTLE ?? 1) });
    const log: string[] = [];
    const t0 = Date.now();
    const note = (s: string) => log.push(`${Date.now() - t0} ${s}`);
    page.on('console', m => note(`console ${m.text()}`));
    page.on('framenavigated', f => note(`navigated ${f.url()}`));
    page.on('requestfailed', r => note(`failed ${r.url()} ${r.failure()?.errorText}`));
    page.on('response', r => { if (r.status() >= 400) note(`status ${r.status()} ${r.url()}`); });
    page.on('response', r => { if (r.url().includes('/api/train')) note(`response ${r.status()} ${r.url()}`); });
    await page.exposeFunction('__note', (s: string) => note(`page ${s}`));
    await page.addInitScript(() => {
      for (const type of ['pointerdown','pointerup','mousedown','mouseup','click']) {
        document.addEventListener(type, e => (window as any).__note(`${type} ${(e.target as Element)?.tagName}.${(e.target as Element)?.className} disabled=${(e.target as any)?.disabled} trusted=${e.isTrusted}`), true);
      }
      new MutationObserver(records => {
        for (const r of records) {
          const t = r.target as Element;
          if (r.type === 'attributes' && t.matches?.('button.start-train')) (window as any).__note(`button ${r.attributeName}=${t.getAttribute(r.attributeName ?? '')}`);
          for (const n of r.addedNodes) if ((n as Element).matches?.('.why')) (window as any).__note(`why ${(n as Element).textContent}`);
          for (const n of r.removedNodes) if ((n as Element).querySelector?.('button.start-train') || (n as Element).matches?.('button.start-train')) (window as any).__note('button removed');
        }
      }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['disabled', 'class'] });
    });
    onTestFinished(ctx => { if (true) { console.log(log.join('\n'));  } });
    let seen = 0;
    const poller = setInterval(() => { const out = loop.output(); const fresh = out.slice(seen, out.lastIndexOf('\n') + 1); seen += fresh.length; for (const line of fresh.split('\n').filter(Boolean)) note(`loop ${line.slice(0, 200)}`); }, 20);
    onTestFinished(() => clearInterval(poller));
    let release = () => {};
    const held = new Promise<void>(r => { release = r; });
    if (process.env.HOLD_WB) {
      await page.route(/\/workbench\/files\.(js|css)/, async route => { note(`holding ${route.request().url()}`); await held; await route.continue(); });
    }
    await page.goto(url);
    await page.locator('nav.pages').getByRole('link', { name: 'system', exact: true }).click();
    await page.locator('section.lane[data-branch="train"]').waitFor({ timeout: WAIT_MS });
    await expect.poll(() => loop.ticks(), { timeout: WAIT_MS }).toBeGreaterThanOrEqual(2);
    const button = page.getByRole('button', { name: 'Start a train now' });
    await expect.poll(() => button.isEnabled(), { timeout: WAIT_MS }).toBe(true);

    note('hover');
    await button.hover();
    await page.mouse.down();
    note(`down box ${JSON.stringify(await button.boundingBox())}`);
    fixture.listPulls([...open, { ...feeder(15, heads[15] ?? ''), conflicting: true }]);
    await page.locator('section.apart li.cell[data-pull="15"]').waitFor({ timeout: WAIT_MS });
    if (process.env.CSS_PROBE) {
      const f = path.resolve('packages/twilight-factory/review-site/format-probe-zz.css');
      writeFileSync(f, '@layer probe{a{color:red}}\n'); note('css written');
      await new Promise(r => setTimeout(r, 1000));
      writeFileSync(f, '@layer probe {\n  a {\n    color: red;\n  }\n}\n'); note('css formatted');
      await new Promise(r => setTimeout(r, 1000));
      rmSync(f, { force: true }); note('css removed');
      await new Promise(r => setTimeout(r, 2000));
    }
    if (process.env.HOLD_WB) { release(); await new Promise(r => setTimeout(r, 4000)); note(`after wb box ${JSON.stringify(await button.boundingBox())}`); }
    note(`15 shown box ${JSON.stringify(await button.boundingBox())}`);
    if (process.env.WAIT_AGENT) { await expect.poll(() => loop.output().includes('agent: start'), { timeout: WAIT_MS }).toBe(true); await new Promise(r => setTimeout(r, 1500)); note(`after agent box ${JSON.stringify(await button.boundingBox())}`); }
    await page.mouse.up();
    note('up');

    try {
      await expect.poll(() => opened(loop.sent()), { timeout: WAIT_MS }).toEqual([['train-2', 'Train 2']]);
    } catch {
      throw new Error(`PROBE\n${log.filter(l => !/loop tick:|no fixture|vscode|Failed to load|INFO/.test(l)).join('\n')}\nSENT ${loop.sent().map(r => `${r.method} ${pathOf(r)}`).join(' | ')}`);
    }
    note('opened');
    await new Promise(r => setTimeout(r, 300));
  }, 120_000);
});
