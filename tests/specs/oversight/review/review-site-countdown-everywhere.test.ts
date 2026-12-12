/**
 * tf's countdown clock beyond the pull requests waiting for the next train (#2952, #2944): a testing train's run counts
 * down against how long recent green train runs took, and each scheduled agent counts down to its next run.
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

const git = (cwd: string, args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

// A pull request's head: one commit on main adding a file of its own.
const head = (cwd: string, number: number) => {
  git(cwd, ['checkout', '-q', '--detach', 'refs/remotes/origin/main']);
  writeFileSync(path.join(cwd, `pr-${number}.txt`), `${number}\n`);
  git(cwd, ['add', '.']);
  git(cwd, ['commit', '-q', '-m', `pull request #${number}`]);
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

const MINUTE_MS = 60_000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

const apiRun = (id: number, branch: string, sha: string, status: string, conclusion: string | null, started: string, updated: string) => ({
  id,
  status,
  conclusion,
  head_sha: sha,
  head_branch: branch,
  display_title: 'Tests',
  html_url: `https://github.com/${REPO}/actions/runs/${id}`,
  created_at: started,
  updated_at: updated,
  run_started_at: started,
});

// #11 rides a train whose run started 10 minutes ago. Recent green train runs took 40 minutes, so about 30 are left.
const withTrain = () => {
  const cwd = gitRepo();
  const rider = head(cwd, 11);
  git(cwd, ['checkout', '-q', '--detach', 'refs/remotes/origin/main']);
  git(cwd, ['merge', '-q', '--no-ff', '-m', `Train: ${rider}`, rider]);
  const train = git(cwd, ['rev-parse', 'HEAD']);
  git(cwd, ['update-ref', 'refs/remotes/origin/train', train]);
  git(cwd, ['checkout', '-q', 'main']);
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-countdown-train-fixture-'));
  const repo = `repos/${REPO}`;
  const pulls = [pull(11, 'Ride the train', 'issue-11', rider), pull(20, 'Train', 'train', train)];
  write(dir, `${repo}/pulls.json`, pulls);
  const details = {
    pr11: { number: 11, title: 'Ride the train', body: '', mergeable: 'MERGEABLE', closingIssuesReferences: { nodes: [] } },
    pr20: { number: 20, title: 'Train', body: `A train.\n\nRiders:\n- #11 at ${rider}`, mergeable: 'MERGEABLE', closingIssuesReferences: { nodes: [] } },
  };
  write(dir, 'graphql#PullRequestDetails.json', { data: { repository: details } });
  write(dir, `${RECORDS_OPERATION}.json`, recordsFromDetails(REPO, pulls, details));
  write(dir, `${repo}/actions/workflows/train-tests.yml/runs?head_sha=${train}.json`, {
    total_count: 1,
    workflow_runs: [apiRun(201, 'train', train, 'in_progress', null, ago(10 * MINUTE_MS), ago(MINUTE_MS))],
  });
  write(dir, `${repo}/actions/runs/201/jobs.json`, {
    total_count: 1,
    jobs: [
      {
        id: 7,
        name: 'Train tests',
        status: 'in_progress',
        conclusion: null,
        started_at: ago(10 * MINUTE_MS),
        completed_at: null,
        steps: [{ name: 'Specs', number: 1, status: 'in_progress', conclusion: null }],
      },
    ],
  });
  write(dir, `${repo}/commits/${train}/check-runs.json`, { total_count: 0, check_runs: [] });
  const green = [apiRun(101, 'train', 'b'.repeat(40), 'completed', 'success', ago(6 * 60 * MINUTE_MS), ago(6 * 60 * MINUTE_MS - 40 * MINUTE_MS))];
  write(dir, `${repo}/actions/workflows/train-tests.yml/runs?status=success.json`, { total_count: green.length, workflow_runs: green });
  return { cwd, dir };
};

/** A train's run shows how long it has left before it should be done, as the waiting pull requests show their train's departure. */
describe.skip("The countdown clock on a testing train's run", () => {
  /**
   * The budget is how long recent green train runs took, the same estimate the run's text gave as "about 30m left"
   * before the clock replaced it: 40 minutes. Ten minutes in, about 30 are left and a quarter of the ring is gone. The
   * run's text no longer says it too.
   */
  test("A testing train's lane shows a clock with the time left against recent green train runs", async () => {
    const { cwd, dir } = withTrain();
    const { log } = await proxyRequests();
    const env = startLoop(cwd, { ...process.env, ...proxyEnv(dir, log), GH_TOKEN: 'gho_review' });
    const url = await serve(cwd, env);
    const page = await browser.newPage({ reducedMotion: 'reduce' });
    onTestFinished(() => page.close());
    await page.goto(new URL('/trains/', url).href);

    const lane = page.locator('section.lane[data-branch="train"][data-state="testing"]');
    await lane.waitFor({ timeout: WAIT_MS });
    const clock = lane.locator('header .countdown');
    await clock.waitFor({ timeout: WAIT_MS });
    expect(await clock.getAttribute('aria-label')).toMatch(/^the run should end in (?<minutes>30|31)m$/);
    const left = Number(await clock.evaluate(each => getComputedStyle(each).getPropertyValue('--left')));
    expect(left).toBeGreaterThan(0.7);
    expect(left).toBeLessThan(0.8);
    expect(await lane.locator('header .run').textContent()).not.toMatch(/left/);
    expect(await page.locator('section.lane li.cell .countdown').count()).toBe(0);
  }, 90_000);
});

// One scheduled agent, daily at 03:00 UTC, that ran already and is due again next year; one turned off.
const withAgents = () => {
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  for (const [name, active] of [
    ['nightly', true],
    ['weekly', false],
  ] as const) {
    mkdirSync(path.join(cwd, 'agents', name), { recursive: true });
    writeFileSync(path.join(cwd, 'agents', name, 'agent.json'), JSON.stringify({ name, cron: '0 3 * * *', active }));
    const state = path.join(cwd, '.worktrees', `agent-${name}`, '.state', 'scheduled', 'agent.json');
    mkdirSync(path.dirname(state), { recursive: true });
    writeFileSync(state, JSON.stringify({ state: 'complete', tries: 1, due: '2027-12-01T03:00:00.000Z' }));
  }
  return cwd;
};

// The time to the next 03:00 UTC, as a share of the day between two fires.
const shareToNextFire = () => {
  const now = new Date();
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 3, 0);
  const ms = next > now.getTime() ? next - now.getTime() : next + 86_400_000 - now.getTime();
  return ms / 86_400_000;
};

/** The pane's scheduled agents list counts down to each agent's next run (#2952). */
describe.skip("The countdown clock on a scheduled agent's next run", () => {
  /**
   * The ring is the time left of the day between the cron's last fire and its next. An agent that is off has no next
   * run, so it has no clock.
   */
  test("The review site's scheduled agents list shows a clock to each active agent's next run", async () => {
    const cwd = withAgents();
    const { log } = await proxyRequests();
    const env = startLoop(cwd, { ...process.env, ...proxyEnv('review/review-files', log), GH_TOKEN: 'gho_review' });
    const url = await serve(cwd, env);
    const page = await browser.newPage({ reducedMotion: 'reduce' });
    onTestFinished(() => page.close());
    await page.goto(url);
    await page.locator('nav.pages').getByRole('link', { name: 'mod', exact: true }).click();
    await page.locator('header.status-bar .status-row').getByRole('button', { name: 'scheduled agents' }).click();
    const dropdown = page.locator('header.status-bar .pane-popover');

    const nightly = dropdown.locator('.scheduled-agent', { hasText: 'nightly' });
    await nightly.waitFor({ timeout: WAIT_MS });
    expect(await nightly.locator('.next').textContent()).toMatch(/^\d{4}-\d{2}-\d{2} 03:00 UTC$/);
    const clock = nightly.locator('.countdown');
    await clock.waitFor({ timeout: WAIT_MS });
    expect(await clock.getAttribute('aria-label')).toMatch(/^the next run starts in \d+[mh]$/);
    const left = Number(await clock.evaluate(each => getComputedStyle(each).getPropertyValue('--left')));
    expect(Math.abs(left - shareToNextFire())).toBeLessThan(0.01);

    expect(await dropdown.locator('.scheduled-agent', { hasText: 'weekly' }).locator('.countdown').count()).toBe(0);
  }, 90_000);
});
