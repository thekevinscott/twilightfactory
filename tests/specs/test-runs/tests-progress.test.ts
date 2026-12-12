/**
 * The tests job posts its progress as a GitHub check run, so a run shows how far it got and which tests failed before it ends (#1025). The suite runs in one job since #2357.
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { parse } from 'yaml';
import { createPoster } from '../../../.github/scripts/tests-progress.mjs';
import ProgressReporter from '../../progress-reporter.ts';

interface Call {
  method: string;
  url: string;
  body: { name?: string; head_sha?: string; status?: string; conclusion?: string; output: { title: string; summary: string } };
}

const recorder = (fail = false) => {
  const calls: Call[] = [];
  const fetch = (url: string, init: { method: string; body: string }) => {
    calls.push({ method: init.method, url, body: JSON.parse(init.body) });
    if (fail) {
      return Promise.reject(new Error('network down'));
    }
    return Promise.resolve(new Response(JSON.stringify({ id: 77 }), { status: 201 }));
  };
  return { calls, fetch };
};

const env = { GITHUB_TOKEN: 'token', GITHUB_SHA: 'abc123', GITHUB_REPOSITORY: 'owner/repo' };
const progress = (done: number, total: number, failed: string[] = [], finished = false) => ({ done, total, failed, finished, ok: failed.length === 0 });

/** The poster script and the vitest reporter that feeds it, plus their wiring in tests.yml. */
describe.skip('The tests job reports its progress as a check run (#1025)', () => {
  /** The first update opens one check run, `tests progress`, on the commit being tested. One job runs the suite, so the name carries no shard (#2357). */
  test('It creates one check run named tests progress on the commit under test', async () => {
    const { calls, fetch } = recorder();
    const poster = createPoster({ env, fetch, log: () => undefined, now: () => 0 });
    await poster.update(progress(0, 10));
    expect(calls).toEqual([
      {
        method: 'POST',
        url: 'https://api.github.com/repos/owner/repo/check-runs',
        body: { name: 'tests progress', head_sha: 'abc123', status: 'in_progress', output: { title: '0/10', summary: '' } },
      },
    ]);
  });

  /** Updates are throttled to one every 5 seconds to stay inside the shared GitHub rate limit. */
  test('It updates the title and lists failed tests, at most once every 5 seconds', async () => {
    const { calls, fetch } = recorder();
    let clock = 0;
    const poster = createPoster({ env, fetch, log: () => undefined, now: () => clock });
    await poster.update(progress(0, 10));
    clock = 4999;
    await poster.update(progress(2, 10));
    clock = 5000;
    await poster.update(progress(4, 10, ['a > fails', 'b > also fails']));
    expect(calls).toHaveLength(2);
    expect(calls[1]).toMatchObject({
      method: 'PATCH',
      url: 'https://api.github.com/repos/owner/repo/check-runs/77',
      body: { output: { title: '4/10', summary: 'a > fails\nb > also fails' } },
    });
  });

  /** The final update always goes out, so a check run never sits in progress after its job ends. */
  test('It completes the check run when the job ends, whatever the throttle says', async () => {
    const { calls, fetch } = recorder();
    const poster = createPoster({ env, fetch, log: () => undefined, now: () => 0 });
    await poster.update(progress(0, 2));
    await poster.finish(progress(2, 2, ['a > fails'], true));
    expect(calls[1]?.body).toMatchObject({ status: 'completed', conclusion: 'failure', output: { title: '2/2', summary: 'a > fails' } });

    const green = recorder();
    const passing = createPoster({ env, fetch: green.fetch, log: () => undefined, now: () => 0 });
    await passing.finish(progress(2, 2, [], true));
    expect(green.calls.at(-1)?.body).toMatchObject({ status: 'completed', conclusion: 'success' });
  });

  /** A job that crashed before vitest finished must not leave a passing check behind. */
  test('A job that ended without finishing its run completes as a failure', async () => {
    const { calls, fetch } = recorder();
    const poster = createPoster({ env, fetch, log: () => undefined, now: () => 0 });
    await poster.finish(progress(1, 5));
    expect(calls.at(-1)?.body).toMatchObject({ status: 'completed', conclusion: 'failure' });
  });

  /** Progress is a side channel: a GitHub error must not fail the job or spill a stack trace into its log. */
  test('A failed API call logs one line and never throws', async () => {
    const { fetch } = recorder(true);
    const lines: string[] = [];
    const poster = createPoster({
      env,
      fetch,
      log: (line: string) => {
        lines.push(line);
      },
      now: () => 0,
    });
    await expect(poster.update(progress(0, 1))).resolves.toBeUndefined();
    await expect(poster.finish(progress(1, 1, [], true))).resolves.toBeUndefined();
    expect(lines).toHaveLength(2);
    expect(lines.every(line => !line.includes('\n'))).toBe(true);
  });

  /** Local runs have no token or commit, so the poster stays silent there. */
  test('Outside CI, with no token or commit, it does nothing', async () => {
    const { calls, fetch } = recorder();
    for (const partial of [{}, { GITHUB_SHA: 'abc123' }, { GITHUB_TOKEN: 'token' }]) {
      const poster = createPoster({ env: partial, fetch, log: () => undefined, now: () => 0 });
      await poster.update(progress(0, 1));
      await poster.finish(progress(1, 1, [], true));
    }
    expect(calls).toEqual([]);
  });

  /** The reporter writes a JSON file after each test, which the poster reads to build its update. */
  test('The reporter writes done, total and the full names of failed tests as tests finish', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'tests-progress-')), 'progress.json');
    const reporter = new ProgressReporter(file);
    const read = () => JSON.parse(readFileSync(file, 'utf8'));
    const testCase = (fullName: string, state: string) => ({ type: 'test', fullName, result: () => ({ state }) });
    const cases = [testCase('a > passes', 'passed'), testCase('a > fails', 'failed'), testCase('b > skipped', 'skipped')];
    const module = { children: { allTests: () => cases.values() } };

    reporter.onTestModuleCollected(module as never);
    expect(read()).toEqual({ done: 0, total: 3, failed: [], finished: false, ok: true });
    for (const each of cases) {
      reporter.onTestCaseResult(each as never);
    }
    expect(read()).toEqual({ done: 3, total: 3, failed: ['a > fails'], finished: false, ok: false });
    reporter.onTestRunEnd([], [], 'failed');
    expect(read()).toMatchObject({ done: 3, total: 3, finished: true, ok: false });
  });

  /** The check-runs API needs `checks: write`, and the one tests job runs the poster with no shard index (#2357). */
  test('tests.yml wires the reporter and the poster into the tests job, with checks: write', () => {
    const workflow = parse(readFileSync(new URL('../../../.github/workflows/tests.yml', import.meta.url), 'utf8'));
    const job = workflow.jobs.tests;
    expect(job.permissions).toMatchObject({ contents: 'read', checks: 'write' });
    const step = job.steps.find((each: { run?: string }) => each.run?.includes('tests/docker/run.sh'));
    expect(step.run).toContain('--reporter=./tests/progress-reporter.ts');
    expect(step.run).toMatch(/\.github\/scripts\/tests-progress\.mjs tests-progress\/progress\.json/);
    expect(step.env?.GITHUB_TOKEN).toMatch(/^\$\{\{ github\.token \}\}$/);
  });
});

/**
 * A train's run posts its progress where tf looks for it, on the train's head, and each failure carries its first
 * message line, so the system tab can show what failed while the run goes on (#2725).
 */
describe.skip("A train's progress lands on its head, with each failure's message (#2725)", () => {
  /** train-tests.yml runs on pull_request, whose GITHUB_SHA is GitHub's merge commit; tf reads the train's head. */
  test('The poster posts on PROGRESS_SHA when set, and train-tests.yml sets it to the pull request head', async () => {
    const { calls, fetch } = recorder();
    const poster = createPoster({ env: { ...env, PROGRESS_SHA: 'head456' }, fetch, log: () => undefined, now: () => 0 });
    await poster.update(progress(0, 10));
    expect(calls[0]?.body.head_sha).toBe('head456');

    const workflow = parse(readFileSync(new URL('../../../.github/workflows/train-tests.yml', import.meta.url), 'utf8'));
    const step = workflow.jobs.tests.steps.find((each: { name?: string }) => each.name === 'Specs');
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the workflow's own expression, as written in the YAML.
    expect(step.env?.PROGRESS_SHA).toBe('${{ github.event.pull_request.head.sha }}');
  });

  /** The failure's first message line goes under its name, indented, so the summary still reads one name per line. */
  test("The reporter writes a failed test's first message line under its name", () => {
    const file = join(mkdtempSync(join(tmpdir(), 'tests-progress-')), 'progress.json');
    const reporter = new ProgressReporter(file);
    const failing = {
      type: 'test',
      fullName: 'a > fails',
      result: () => ({ state: 'failed', errors: [{ message: 'expected 1 to be 2\n\n- Expected\n+ Received', name: 'AssertionError' }] }),
    };
    reporter.onTestModuleCollected({ children: { allTests: () => [failing].values() } } as never);
    reporter.onTestCaseResult(failing as never);
    expect(JSON.parse(readFileSync(file, 'utf8')).failed).toEqual(['a > fails\n  AssertionError: expected 1 to be 2']);
  });
});

/**
 * A train retries a failed spec (#3532), so a flake passes without a trace. The reporter prints each test that failed
 * and then passed on a retry into the job's log, so tf can read it there and file a bug for it (#3541).
 */
describe.skip('The reporter names each test that passed on a retry in the log (#3541)', () => {
  /** One block per flaky test: `FLAKY file > name`, the failed attempt's error with its location, then a rule. */
  test('A test that failed and then passed on a retry is printed with its first error; others print nothing', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'tests-progress-')), 'progress.json');
    const printed: string[] = [];
    const reporter = new ProgressReporter(file, text => {
      printed.push(text);
    });
    const module = { relativeModuleId: 'tests/specs/pane.test.ts' };
    const error = {
      name: 'AssertionError',
      message: 'expected "idle" to be "testing"',
      stacks: [{ file: join(process.cwd(), 'tests/specs/pane.test.ts'), line: 12, column: 5 }],
    };
    const flaky = {
      type: 'test',
      fullName: 'The pane > shows the train',
      module,
      result: () => ({ state: 'passed', errors: [error] }),
      diagnostic: () => ({ retryCount: 1, flaky: true }),
    };
    const steady = {
      type: 'test',
      fullName: 'The pane > draws',
      module,
      result: () => ({ state: 'passed' }),
      diagnostic: () => ({ retryCount: 0, flaky: false }),
    };
    reporter.onTestCaseResult(steady as never);
    reporter.onTestCaseResult(flaky as never);
    expect(printed.join('').split('\n')).toEqual([
      'FLAKY tests/specs/pane.test.ts > The pane > shows the train',
      'AssertionError: expected "idle" to be "testing"',
      ' ❯ tests/specs/pane.test.ts:12:5',
      '⎯⎯⎯⎯⎯⎯⎯⎯',
      '',
    ]);
  });
});
