/**
 * A running train says more than "running specs" in the system tab (#2725): how many specs ran, what failed so far
 * and why, and how long is left, drawn as tf's countdown clock (#2952).
 */
import { type Browser, chromium } from 'playwright-core';
import { afterAll, beforeAll, expect, onTestFinished, test } from 'vitest';
import { lane, run, serve, setUp, WAIT_MS, write } from './system-fixture.ts';

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
});

/**
 * A running train says more than "running specs" (#2725): its step, how many specs ran of how many, how many failed so
 * far with each failed spec's name and first message line, how long it has run, and about how long is left, from how
 * long recent green train runs took. The time left is the countdown clock beside the text, not words in it (#2952).
 */
test.skip('A running train shows its specs count, its failures so far with their messages, and its time elapsed and left', async () => {
  const { cwd, train, fixture } = setUp();
  const { log } = await proxyRequests();
  const id = Number.parseInt(train.slice(0, 6), 16);
  const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  const running = run(train, 'in_progress', null);
  Object.assign(running.workflow_runs[0] ?? {}, { created_at: minutesAgo(10), run_started_at: minutesAgo(10), updated_at: minutesAgo(1) });
  // Three green train runs of 38, 40 and 42 minutes: about 40 minutes a train.
  const green = (index: number, minutes: number) => ({
    ...run(train, 'completed', 'success').workflow_runs[0],
    id: 100 + index,
    head_sha: `${index}`.repeat(40),
    run_started_at: minutesAgo(200 + index * 60),
    created_at: minutesAgo(200 + index * 60),
    updated_at: minutesAgo(200 + index * 60 - minutes),
  });
  const progress = (dir: string, repo: string) => {
    write(dir, `${repo}/actions/runs/${id}/jobs.json`, {
      total_count: 1,
      jobs: [
        {
          id: 7,
          name: 'Train tests',
          status: 'in_progress',
          conclusion: null,
          started_at: minutesAgo(10),
          completed_at: null,
          steps: [
            { name: 'Set up job', number: 1, status: 'completed', conclusion: 'success' },
            { name: 'Specs', number: 2, status: 'in_progress', conclusion: null },
            { name: 'Timing budgets', number: 3, status: 'queued', conclusion: null },
          ],
        },
      ],
    });
    write(dir, `${repo}/commits/${train}/check-runs.json`, {
      total_count: 1,
      check_runs: [
        {
          id: 8,
          name: 'tests progress',
          status: 'in_progress',
          conclusion: null,
          output: {
            title: '312/545',
            summary:
              'tests/specs/a.test.ts > It opens the pane\n  AssertionError: expected 1 to be 2\ntests/specs/b.test.ts > It lands the train\n  Error: timed out',
          },
        },
      ],
    });
    write(dir, `${repo}/actions/workflows/train-tests.yml/runs?status=success.json`, {
      total_count: 3,
      workflow_runs: [green(1, 38), green(2, 40), green(3, 42)],
    });
  };
  const env = startLoop(cwd, { ...process.env, ...proxyEnv(fixture(running, progress), log), GH_TOKEN: 'gho_review' });
  const url = await serve(cwd, env);
  const page = await browser.newPage();
  onTestFinished(() => page.close());
  await page.goto(url);

  await page.locator('nav.pages').getByRole('link', { name: 'trains', exact: true }).click();
  const shown = lane(page, 'train');
  await shown.locator('header .state', { hasText: 'running specs, 312 of 545, 2 failed' }).waitFor({ timeout: WAIT_MS });
  expect(await shown.locator('header .state').textContent()).toMatch(/running specs, 312 of 545, 2 failed, 1[01]m$/);
  expect(await shown.locator('header .countdown').getAttribute('aria-label')).toMatch(/^the run should end in (?:29|30|31)m$/);
  const failures = shown.locator('.failures li');
  expect(await failures.locator('.name').allInnerTexts()).toEqual(['tests/specs/a.test.ts > It opens the pane', 'tests/specs/b.test.ts > It lands the train']);
  expect(await failures.locator('.message').allInnerTexts()).toEqual(['AssertionError: expected 1 to be 2', 'Error: timed out']);
}, 90_000);
