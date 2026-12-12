/**
 * tf's loop streams every machine's state on `/api/machines` for the live view of its system (#2533). Most of what
 * lands comes through fix trains, which decide outside the regular train's machine, so each open one is in the stream
 * too, with its pull request, members, test run and state, until its pull request closes (#2699). Driven through
 * `tf run` against a local origin and fixture GitHub, read through `tf review-server` as a browser would.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';
import { buildBranch, feeder, github, repos, runLoop, trainRun } from './train-loop.ts';

interface Machine {
  machine: string;
  id: string;
  state: string;
  input: Record<string, unknown>;
}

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

// Reads events off the stream until one is `wanted`, or the stream ends; returns the last one read.
const followUntil = async (url: string, wanted: (machines: Machine[]) => boolean) => {
  const answer = await fetch(url, { signal: AbortSignal.timeout(25_000) }).catch(() => undefined);
  const reader = answer?.body?.getReader();
  if (!reader) {
    return [];
  }
  const decoder = new TextDecoder();
  let buffered = '';
  let last: Machine[] = [];
  try {
    for (let read = await reader.read(); !read.done; read = await reader.read()) {
      buffered += decoder.decode(read.value, { stream: true });
      const events = buffered.split('\n\n');
      buffered = events.pop() ?? '';
      for (const event of events) {
        const data = event
          .split('\n')
          .filter(line => line.startsWith('data: '))
          .map(line => line.slice('data: '.length))
          .join('\n');
        last = (JSON.parse(data) as { machines: Machine[] }).machines;
        if (wanted(last)) {
          await reader.cancel();
          return last;
        }
      }
    }
  } catch {
    return last;
  }
  return last;
};

const fixTrain = (machines: Machine[], branch: string) => machines.find(each => each.machine === 'fix-train' && each.id === branch);

/**
 * Two halves of failed train #40: split-40-a, pull request #41 with #12 and #15, its run in progress, and split-40-b,
 * pull request #42 with #17 alone, its run failed on the current main, which names #17 the culprit. Each shows in the
 * stream with its state and inputs. Once #41 closes, split-40-a leaves the stream (#2699).
 */
test.skip('Under merge = train, each open fix train is in the machine stream until its pull request closes', async () => {
  const { author, checkout, heads } = repos([12, 15, 17]);
  writeFileSync(path.join(checkout, '.twilightfactory.toml'), 'merge = "train"\n\n[review.server]\nport = 0\n');
  const a = buildBranch(author, 'split-40-a', [12, 15], heads);
  const b = buildBranch(author, 'split-40-b', [17], heads);
  const pulls = [feeder(12, heads[12] ?? ''), feeder(15, heads[15] ?? ''), feeder(17, heads[17] ?? '')];
  const halfA = { number: 41, ref: 'split-40-a', sha: a, autoMerge: true };
  const halfB = { number: 42, ref: 'split-40-b', sha: b, autoMerge: true };
  const fixture = github([...pulls, halfA, halfB]);
  fixture.runs(a, trainRun(9, a, null, 'in_progress'));
  fixture.runs(b, trainRun(10, b, 'failure'));
  fixture.failedJob(10);
  const loop = await runLoop(checkout, fixture.dir);
  const site = (await serve(checkout, loop.env)).replace(/k\/[0-9a-f]+\/$/, '');

  const both = await followUntil(`${site}api/machines`, each => fixTrain(each, 'split-40-a') !== undefined && fixTrain(each, 'split-40-b') !== undefined);
  expect(fixTrain(both, 'split-40-a')).toMatchObject({ state: 'WAIT', input: { pullRequest: 41, pulls: [12, 15], run: 'running' } });
  expect(fixTrain(both, 'split-40-b')).toMatchObject({ state: 'CULPRIT', input: { pullRequest: 42, pulls: [17], run: 'failed' } });

  fixture.listPulls([...pulls, halfB]);
  const closed = await followUntil(`${site}api/machines`, each => fixTrain(each, 'split-40-a') === undefined);
  expect(fixTrain(closed, 'split-40-a')).toBeUndefined();
  expect(fixTrain(closed, 'split-40-b')).toMatchObject({ state: 'CULPRIT' });
}, 90_000);
