/**
 * Pull requests Kevin picks on the system tab and drops on the New train zone start a train holding only them, also
 * when no train is in flight. The ones he left out wait for the next regular train (#2892, #2872, #2732). The drop
 * reaches tf through the review site's /api, as the tab sends it. Driven through the review site, `tf run` and a local
 * origin with fixture GitHub.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';
import { bodyOf, buildBranch, contains, feeder, github, pathOf, repos, runLoop, type Sent, trainRun } from '../../merging/train/train-loop.ts';

const WAIT_MS = 30_000;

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

/**
 * No regular train is open, and #12, #13 and #14 wait because another train's run waits for a runner. Kevin drops #13
 * and #14 on the New train zone. Once a runner is free, tf opens the train holding those two and not #12.
 */
test.skip('With no train in flight, picked pull requests dropped on the New train zone start a train holding only them', async () => {
  const { origin, author, checkout, heads } = repos([12, 13, 14, 15]);
  appendFileSync(path.join(checkout, '.twilightfactory.toml'), '\n[review.server]\nport = 0\n');
  const queued = buildBranch(author, 'split-40-b', [15], heads);
  const fixture = github([
    ...[12, 13, 14, 15].map(number => feeder(number, heads[number] ?? '')),
    { number: 42, ref: 'split-40-b', sha: queued, autoMerge: true },
  ]);
  fixture.runs(queued, trainRun(10, queued, null, 'queued'));
  const loop = await runLoop(checkout, fixture.dir);
  const url = await serve(checkout, loop.env);
  await expect.poll(() => loop.ticks(), { timeout: WAIT_MS }).toBeGreaterThanOrEqual(2);
  expect(opened(loop.sent())).toEqual([]);

  const answer = await fetch(`${url}api/train/start?pulls=13,14`, { method: 'POST' });
  expect(answer.status).toBe(200);
  const asked = loop.ticks();
  await expect.poll(() => loop.ticks(), { timeout: WAIT_MS }).toBeGreaterThanOrEqual(asked + 2);
  expect(opened(loop.sent())).toEqual([]);

  fixture.runs(queued, trainRun(10, queued, null, 'in_progress'));
  await expect.poll(() => opened(loop.sent()), { timeout: WAIT_MS }).toEqual([['train', 'Train']]);
  expect([12, 13, 14].map(number => contains(origin, heads[number] ?? '', 'refs/heads/train'))).toEqual([false, true, true]);
}, 120_000);
