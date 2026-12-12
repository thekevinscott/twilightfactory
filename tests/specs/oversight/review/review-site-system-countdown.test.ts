/**
 * A pull request waiting for the next train shows a small countdown clock at its circle's top left: a ring that
 * empties as the 30 minutes until that train leaves run out (#2944, #2217, #2618).
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type Browser, chromium } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from 'vitest';
import { RECORDS_OPERATION, recordsFromDetails } from '../../../pull-request-records.ts';

const WAIT_MS = 20_000;
const REPO = 'thekevinscott/twilightfactory';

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

const git = (cwd: string, args: string[], date?: Date) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], {
    cwd,
    encoding: 'utf8',
    env: date ? { ...process.env, GIT_COMMITTER_DATE: date.toISOString(), GIT_AUTHOR_DATE: date.toISOString() } : process.env,
  }).trim();

// A pull request's head: one commit on main adding a file of its own, committed at `date`.
const head = (cwd: string, number: number, date = new Date()) => {
  git(cwd, ['checkout', '-q', '--detach', 'refs/remotes/origin/main']);
  writeFileSync(path.join(cwd, `pr-${number}.txt`), `${number}\n`);
  git(cwd, ['add', '.']);
  git(cwd, ['commit', '-q', '-m', `pull request #${number}`], date);
  return git(cwd, ['rev-parse', 'HEAD']);
};

const pull = (number: number, title: string, ref: string, sha: string) => ({
  number,
  node_id: `PR_node${number}`,
  title,
  body: null,
  html_url: `https://github.com/${REPO}/pull/${number}`,
  draft: false,
  user: { login: 'thekevinbot' },
  head: { ref, sha },
  base: { ref: 'main' },
  labels: [],
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
  closed_at: null,
  merged_at: null,
  auto_merge: null,
});

const write = (dir: string, file: string, body: unknown) => {
  const at = path.join(dir, 'api.github.com', file);
  mkdirSync(path.dirname(at), { recursive: true });
  writeFileSync(at, JSON.stringify(body));
};

// #11 rides a train still testing; #13, pushed 10 minutes ago, waits for the next one; #14 conflicts with main.
const setUp = () => {
  const cwd = gitRepo();
  const heads: Record<number, string> = {
    11: head(cwd, 11),
    13: head(cwd, 13, new Date(Date.now() - 10 * 60_000)),
    14: head(cwd, 14),
  };
  git(cwd, ['checkout', '-q', '--detach', 'refs/remotes/origin/main']);
  git(cwd, ['merge', '-q', '--no-ff', '-m', `Train: ${heads[11]}`, heads[11]]);
  const train = git(cwd, ['rev-parse', 'HEAD']);
  git(cwd, ['update-ref', 'refs/remotes/origin/train', train]);
  git(cwd, ['checkout', '-q', 'main']);
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const titles: Record<number, string> = { 11: 'Ride the train', 13: 'Wait for the next train', 14: 'Conflict with main' };
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-countdown-fixture-'));
  const repo = `repos/${REPO}`;
  const pulls = [
    ...Object.entries(titles).map(([number, title]) => pull(Number(number), title, `issue-${number}`, heads[Number(number)] ?? '')),
    pull(20, 'Train', 'train', train),
  ];
  write(dir, `${repo}/pulls.json`, pulls);
  const details = Object.fromEntries(
    [...Object.entries(titles), ['20', 'Train']].map(([number, title]) => [
      `pr${number}`,
      {
        number: Number(number),
        title,
        body: number === '20' ? `A train.\n\nRiders:\n- #11 at ${heads[11]}` : '',
        mergeable: number === '14' ? 'CONFLICTING' : 'MERGEABLE',
        closingIssuesReferences: { nodes: [] },
      },
    ]),
  );
  write(dir, 'graphql#PullRequestDetails.json', { data: { repository: details } });
  // The system tab reads them from tf's store, which this query fills (#3390).
  write(dir, `${RECORDS_OPERATION}.json`, recordsFromDetails(REPO, pulls, details));
  write(dir, `${repo}/actions/workflows/train-tests.yml/runs?head_sha=${train}.json`, {
    total_count: 1,
    workflow_runs: [
      {
        id: Number.parseInt(train.slice(0, 6), 16),
        status: 'in_progress',
        conclusion: null,
        head_sha: train,
        display_title: 'Tests',
        html_url: `https://github.com/${REPO}/actions/runs/1`,
        created_at: '2026-12-01T00:00:00Z',
        updated_at: '2026-12-01T00:10:00Z',
        run_started_at: '2026-12-01T00:00:00Z',
      },
    ],
  });
  return { cwd, dir };
};

/** The first use of tf's countdown clock: the time until the next train leaves (#2944). */
describe.skip('The countdown clock on a pull request waiting for the next train', () => {
  /**
   * Kevin: "the PRs that are waiting on the next train should have a small clock icon at the top left or whatever
   * showing how much time is left till departure." One pushed 10 minutes ago has about 20 of its 30 minutes left.
   */
  test('A waiting pull request shows a clock with the time left until the next train, and no other circle does', async () => {
    const { cwd, dir } = setUp();
    const { log } = await proxyRequests();
    const env = startLoop(cwd, { ...process.env, ...proxyEnv(dir, log), GH_TOKEN: 'gho_review' });
    const url = await serve(cwd, env);
    const page = await browser.newPage({ reducedMotion: 'reduce' });
    onTestFinished(() => page.close());
    await page.goto(new URL('/trains/', url).href);

    const waiting = page.locator('section.apart li.cell[data-pull="13"]');
    await waiting.waitFor({ timeout: WAIT_MS });
    const clock = waiting.locator('.countdown');
    await clock.waitFor({ timeout: WAIT_MS });
    expect(await clock.getAttribute('aria-label')).toMatch(/^the next train leaves in (?<minutes>19|20)m$/);
    const left = Number(await clock.evaluate(each => getComputedStyle(each).getPropertyValue('--left')));
    expect(left).toBeGreaterThan(0.6);
    expect(left).toBeLessThan(0.7);

    const box = (each: typeof clock) => each.evaluate(at => at.getBoundingClientRect().toJSON() as DOMRect);
    const cell = await box(waiting);
    const icon = await box(clock);
    expect(icon.width).toBeLessThan(cell.width / 2);
    expect(icon.x + icon.width / 2).toBeLessThan(cell.x + cell.width / 2);
    expect(icon.y + icon.height / 2).toBeLessThan(cell.y + cell.height / 2);

    expect(await page.locator('section.apart li.cell[data-pull="14"] .countdown').count()).toBe(0);
    expect(await page.locator('section.lane li.cell .countdown').count()).toBe(0);
  }, 90_000);
});
