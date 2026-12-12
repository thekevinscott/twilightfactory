/**
 * The review site has a system tab (#1926). Each open train pull request is a lane with what its test run is doing
 * (#2574), every open pull request a cell on the train it rides, the rest apart with why, and a split's culprit marked.
 */
import { type Browser, chromium } from 'playwright-core';
import { afterAll, beforeAll, expect, onTestFinished, test } from 'vitest';
import { cells, lane, REPO, run, serve, setUp, WAIT_MS, write } from './system-fixture.ts';

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
});

/**
 * Against a real git origin, the tab puts each pull request on its train, lists the ones left off with the reason, and
 * marks the culprit.
 */
test.skip('The system tab shows each train as a lane of the pull requests riding it, the rest apart with why, and the culprit', async () => {
  const { cwd, train, fixture } = setUp();
  const { log } = await proxyRequests();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv(fixture(run(train, 'in_progress', null)), log), GH_TOKEN: 'gho_review' });
  const url = await serve(cwd, env);
  const page = await browser.newPage();
  onTestFinished(() => page.close());
  await page.goto(url);

  await page.locator('nav.pages').getByRole('link', { name: 'trains', exact: true }).click();
  await lane(page, 'train').waitFor({ timeout: WAIT_MS });
  expect(new URL(page.url()).pathname).toBe('/trains/');
  expect(await page.locator('nav.pages a[aria-current="page"]').textContent()).toBe('trains');

  expect(await page.locator('section.lane').evaluateAll(lanes => lanes.map(each => (each as HTMLElement).dataset.branch))).toEqual(['train', 'split-19-a']);
  expect(await lane(page, 'train').getAttribute('data-state')).toBe('testing');
  expect(await lane(page, 'train').locator('header a.run').getAttribute('href')).toBe(`https://github.com/${REPO}/actions/runs/1`);
  expect(await cells(lane(page, 'train'))).toEqual(['#11', '#12']);
  expect(await lane(page, 'train').locator('li.cell', { hasText: '#11' }).locator('.title').textContent()).toBe('Add the first rider');
  // Its branch is issue-11, so its circle links issue #11 too (#2213).
  expect(await lane(page, 'train').locator('li.cell[data-pull="11"] a.issue').getAttribute('href')).toBe(`https://github.com/${REPO}/issues/11`);

  expect(await lane(page, 'split-19-a').locator('.state').textContent()).toBe('failed');
  expect(await cells(lane(page, 'split-19-a'))).toEqual(['#16']);
  expect(await lane(page, 'split-19-a').locator('li.cell.culprit .number').allInnerTexts()).toEqual(['#16']);
  expect(await lane(page, 'train').locator('li.cell.culprit').count()).toBe(0);

  const apart = page.locator('section.apart');
  // The queue floats with no card or heading (#2573).
  expect(await apart.locator('h2').count()).toBe(0);
  expect(await cells(apart)).toEqual(['#13', '#14', '#15']);
  const reason = (number: number) =>
    apart
      .locator('li.cell', { hasText: `#${number}` })
      .locator('.reason')
      .textContent();
  expect(await reason(13)).toBe('waiting for the next train');
  expect(await reason(14)).toBe('conflicts with main');
  expect(await reason(15)).toBe('left out of the last build');

  proxyEnv(fixture(run(train, 'completed', 'success')), log);
  await lane(page, 'train').locator('.state', { hasText: 'passed' }).waitFor({ timeout: WAIT_MS });
}, 90_000);

/**
 * A train's header says what its run is doing now, read from the run's job steps and its progress check (#1025), in
 * place of a bare "Train tests testing" (#2574).
 */
test.skip('A train whose run is in its specs shows the step and the specs count, with no "Train tests" label', async () => {
  const { cwd, train, fixture } = setUp();
  const { log } = await proxyRequests();
  const id = Number.parseInt(train.slice(0, 6), 16);
  const progress = (dir: string, repo: string) => {
    write(dir, `${repo}/actions/runs/${id}/jobs.json`, {
      total_count: 1,
      jobs: [
        {
          id: 7,
          name: 'Train tests',
          status: 'in_progress',
          conclusion: null,
          started_at: '2026-12-01T00:01:00Z',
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
      check_runs: [{ id: 8, name: 'tests progress', status: 'in_progress', conclusion: null, output: { title: '312/545', summary: '' } }],
    });
  };
  const env = startLoop(cwd, { ...process.env, ...proxyEnv(fixture(run(train, 'in_progress', null), progress), log), GH_TOKEN: 'gho_review' });
  const url = await serve(cwd, env);
  const page = await browser.newPage();
  onTestFinished(() => page.close());
  await page.goto(url);

  await page.locator('nav.pages').getByRole('link', { name: 'trains', exact: true }).click();
  const header = lane(page, 'train').locator('header');
  await header.locator('.state', { hasText: 'running specs, 312 of 545' }).waitFor({ timeout: WAIT_MS });
  expect(await header.textContent()).not.toContain('Train tests');
}, 90_000);

/**
 * gh's own watch reads a running train's jobs and progress check, conditionally with ETags, and the train tick and the
 * system tab read only its events (#2595). #2574 first read them on every train tick, outside gh, against the rule that
 * tf learns about GitHub from gh's events. Its run text links the running job, where its log shows what it runs (#2724).
 */
test.skip("A running train's step and specs count come from gh's watch, with no jobs or check-run read outside it", async () => {
  const { cwd, train, fixture } = setUp();
  const { log } = await proxyRequests();
  const id = Number.parseInt(train.slice(0, 6), 16);
  const jobs = `/repos/${REPO}/actions/runs/${id}/jobs`;
  const checks = `/repos/${REPO}/commits/${train}/check-runs`;
  const progress = (dir: string, repo: string) => {
    write(dir, `${repo}/actions/runs/${id}/jobs.json`, {
      total_count: 1,
      jobs: [
        {
          id: 7,
          name: 'Train tests',
          html_url: `https://github.com/${REPO}/actions/runs/1/job/7`,
          status: 'in_progress',
          conclusion: null,
          started_at: '2026-12-01T00:01:00Z',
          completed_at: null,
          steps: [
            { name: 'Set up job', number: 1, status: 'completed', conclusion: 'success' },
            { name: 'Specs', number: 2, status: 'in_progress', conclusion: null },
          ],
        },
      ],
    });
    write(dir, `${repo}/actions/runs/${id}/jobs.headers.json`, { etag: '"jobs-1"' });
    write(dir, `${repo}/commits/${train}/check-runs.json`, {
      total_count: 1,
      check_runs: [{ id: 8, name: 'tests progress', status: 'in_progress', conclusion: null, output: { title: '312/545', summary: '' } }],
    });
    write(dir, `${repo}/commits/${train}/check-runs.headers.json`, { etag: '"checks-1"' });
  };
  // gh watches a running train each minute; the spec's loop watches it as often as it polls pull requests.
  const env = startLoop(
    cwd,
    { ...process.env, ...proxyEnv(fixture(run(train, 'in_progress', null), progress), log), GH_TOKEN: 'gho_review', TF_TRAIN_RUN_MS: '300' },
    { watch: '300' },
  );
  const url = await serve(cwd, env);
  const page = await browser.newPage();
  onTestFinished(() => page.close());
  await page.goto(url);

  await page.locator('nav.pages').getByRole('link', { name: 'trains', exact: true }).click();
  await lane(page, 'train').locator('header .state', { hasText: 'running specs, 312 of 545' }).waitFor({ timeout: WAIT_MS });
  expect(await lane(page, 'train').locator('header a.run').getAttribute('href')).toBe(`https://github.com/${REPO}/actions/runs/1/job/7`);

  const sent = (pathname: string) => requestLog(loopLog(log)).filter(({ url: at }) => new URL(at).pathname === pathname);
  // Ten of gh's pull-request polls, at the same pace as its train watch, span several of the loop's ticks.
  await expect
    .poll(() => sent(`/repos/${REPO}/pulls`).filter(({ headers }) => headers['x-tf-path'] === 'event').length, { timeout: 60_000, interval: 100 })
    .toBeGreaterThanOrEqual(10);
  for (const pathname of [jobs, checks]) {
    const reads = sent(pathname);
    expect(reads.length).toBeGreaterThan(1);
    expect(reads.map(({ headers }) => headers['x-tf-path'])).toEqual(reads.map(() => 'event'));
    expect(reads.slice(1).every(({ ifNoneMatch }) => ifNoneMatch !== undefined)).toBe(true);
  }
}, 90_000);
