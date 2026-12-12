import type { Octokit } from '@octokit/rest';
import { asEvent } from './request-path.js';

const split = (repo: string) => {
  const [owner = '', name = ''] = repo.split('/');
  return { owner, repo: name };
};

export interface FailedJob {
  name: string;
  conclusion: string;
  step: string;
  testsRan: boolean;
  error?: string | undefined;
  failingTests?: string[];
}

const STEP_FAILED = new Set(['failure', 'timed_out', 'cancelled']);

// A test step is one named for tests that the failure skipped; tf's tests.yml runs `just test` after setup.
const skippedTests = (steps: { name: string; conclusion: string | null }[], failedAt: number) =>
  steps.slice(failedAt + 1).some(step => step.conclusion === 'skipped' && /\btest\b/i.test(step.name));

const TIMESTAMP = /^\d{4}-\d\d-\d\dT[\d:.]+Z /;
// biome-ignore lint/suspicious/noControlCharactersInRegex: strips ANSI colour codes from job logs.
const ANSI = /\x1b\[[0-9;]*m/g;
const ERROR_LINE = /^(?:##\[error\]|\w*Error:|error:|fatal:)/i;
const EXIT_CODE = '##[error]Process completed with exit code';

// The first error-looking line in the failed step's section, before GitHub's generic exit-code line.
const errorLine = (log: string, step: string): string | undefined => {
  const lines = log.split('\n').map(line => line.replace(TIMESTAMP, '').replace(ANSI, '').trim());
  const start = Math.max(0, lines.indexOf(`##[group]${step}`));
  const section = lines.slice(start);
  return (
    section.find(line => ERROR_LINE.test(line) && !line.startsWith(EXIT_CODE)) ?? section.find(line => line.startsWith(EXIT_CODE))?.replace('##[error]', '')
  );
};

const FAIL = /^FAIL\s+(?<name>\S+ > .+)$/;
const MAX_FAILING_TESTS = 10;

const FLAKY = /^FLAKY\s+(?<name>\S+ > .+)$/;

const endsMessage = (line: string) => FAIL.test(line) || FLAKY.test(line) || line.startsWith('⎯') || line.startsWith('##[');

// The lines after a `FAIL` line: its whole error, up to its `❯ file:line` location. A pane spec's error holds the
// captured screen, whose last rows often show the cause, so none is cut (#3356).
const failureMessage = (after: string[]): string[] => {
  const end = after.findIndex(endsMessage);
  const section = end < 0 ? after : after.slice(0, end);
  const location = section.find(line => line.startsWith('❯'));
  const before = location ? section.slice(0, section.indexOf(location)) : section;
  const message = before.filter(Boolean);
  return location ? [...message, location] : message;
};

export interface FailingTest {
  test: string;
  message: string;
}

// Vitest's summary names each failing test as `FAIL file > name`, then its error. A test that failed and then passed
// on a retry is named the same way with `FLAKY`, by the repository's reporter (#3541).
const named = (log: string, marker: RegExp): FailingTest[] => {
  const lines = log.split('\n').map(line => line.replace(TIMESTAMP, '').replace(ANSI, '').trim());
  const found = new Map<string, string[]>();
  for (const [index, line] of lines.entries()) {
    const name = marker.exec(line)?.groups?.name;
    if (name && !found.has(name) && found.size < MAX_FAILING_TESTS) {
      found.set(name, failureMessage(lines.slice(index + 1)));
    }
  }
  return Array.from(found, ([test, message]) => ({ test, message: message.join('\n') }));
};

const failures = (log: string) => named(log, FAIL);
export const flakyTests = (log: string) => named(log, FLAKY);

// A failing test as `tf test` prints it: its name, then its message indented.
export const failureText = ({ test, message }: FailingTest): string =>
  [
    test,
    ...message
      .split('\n')
      .filter(Boolean)
      .map(text => `  ${text}`),
  ].join('\n');

const failingTests = (log: string): string[] => failures(log).map(failureText);

// A job's log, read for tf's local store, which every reader of a log reads (#3393). It goes as a store fill, not a plain read.
export const jobLog = async (github: Octokit, repo: string, jobId: number): Promise<string> => {
  const { data } = await asEvent(() => github.rest.actions.downloadJobLogsForWorkflowRun({ ...split(repo), job_id: jobId }), 'job logs');
  return String(data);
};

// Reads a job's log by its id: tf passes its store's, so a log is read from GitHub once.
export type JobLogReader = (jobId: number) => Promise<string>;

// Every failed job of a run, with the line that says why its tests never ran, or its failing tests.
export const failedJobs = async (github: Octokit, repo: string, runId: number, log: JobLogReader): Promise<FailedJob[]> => {
  const { data } = await github.rest.actions.listJobsForWorkflowRun({ ...split(repo), run_id: runId, filter: 'latest', per_page: 100 });
  const jobs = data.jobs.filter(job => job.conclusion !== null && STEP_FAILED.has(job.conclusion));
  return Promise.all(
    jobs.map(async job => {
      const steps = (job.steps ?? []).map(({ name, conclusion }) => ({ name, conclusion }));
      const failedAt = steps.findIndex(({ conclusion }) => conclusion !== null && STEP_FAILED.has(conclusion));
      const failedStep = steps[failedAt]?.name ?? 'unknown';
      const failed: FailedJob = { name: job.name, conclusion: job.conclusion ?? '', step: failedStep, testsRan: true };
      const text = await log(job.id).catch(() => '');
      if (failedAt < 0 || !skippedTests(steps, failedAt)) {
        const tests = failingTests(text);
        if (tests.length > 0) {
          failed.failingTests = tests;
        }
        return failed;
      }
      failed.testsRan = false;
      failed.error = errorLine(text, failedStep);
      return failed;
    }),
  );
};

export interface Job {
  id: number;
  name: string;
  url: string;
  status: string;
  conclusion: string;
  startedAt: string;
  completedAt: string;
  steps: { name: string; status: string }[];
}

export type ApiJob = Awaited<ReturnType<Octokit['rest']['actions']['listJobsForWorkflowRun']>>['data']['jobs'][number];

export const toJob = (job: ApiJob): Job => ({
  id: job.id,
  name: job.name,
  url: job.html_url ?? '',
  status: job.status,
  conclusion: job.conclusion ?? '',
  startedAt: job.started_at,
  completedAt: job.completed_at ?? '',
  steps: (job.steps ?? []).map(({ name, status }) => ({ name, status })),
});

// Every job of a run's latest attempt, with when it started and finished.
export const runJobs = async (github: Octokit, repo: string, runId: number): Promise<Job[]> => {
  const { data } = await github.rest.actions.listJobsForWorkflowRun({ ...split(repo), run_id: runId, filter: 'latest', per_page: 100 });
  return data.jobs.map(toJob);
};

export interface RunJob {
  id: number;
  name: string;
  status: string;
  conclusion: string;
  startedAt: string;
  completedAt: string;
  // A failed job's: the step it failed in, the line that says why its tests never ran, or its failing tests.
  step?: string;
  error?: string | undefined;
  failures?: FailingTest[];
  // Its annotations, which tell a test failure from a timeout, a cancel or a lost runner.
  annotations?: string[];
  // Tests that failed and then passed on a retry, when its log was read (#3541).
  flaky?: FailingTest[];
}

// They fill tf's copy of the run, which gh keeps current, so they go as event reads, not plain ones (#3394).
const jobAnnotations = async (github: Octokit, repo: string, jobId: number): Promise<string[]> => {
  const { data } = await asEvent(() => github.rest.checks.listAnnotations({ ...split(repo), check_run_id: jobId, per_page: 100 }), 'runs annotations');
  return data.map(({ message }) => message ?? '').filter(Boolean);
};

const withFlaky = (job: RunJob, text: string): RunJob => {
  const flaky = flakyTests(text);
  return flaky.length > 0 ? { ...job, flaky } : job;
};

// Every job of a run's latest attempt, and for each failed one its log's reason or failing tests (#2688). With
// `passedLogs`, a passed job's log is read too, for the tests it passed only on a retry (#3541).
export const runJobDetails = async (
  github: Octokit,
  repo: string,
  runId: number,
  log: JobLogReader = jobId => jobLog(github, repo, jobId),
  { passedLogs = false } = {},
): Promise<RunJob[]> => {
  const { data } = await github.rest.actions.listJobsForWorkflowRun({ ...split(repo), run_id: runId, filter: 'latest', per_page: 100 });
  return Promise.all(
    data.jobs.map(async job => {
      const found: RunJob = {
        id: job.id,
        name: job.name,
        status: job.status,
        conclusion: job.conclusion ?? '',
        startedAt: job.started_at,
        completedAt: job.completed_at ?? '',
      };
      if (job.conclusion === 'success' && passedLogs) {
        return withFlaky(found, await log(job.id).catch(() => ''));
      }
      if (job.conclusion === null || !STEP_FAILED.has(job.conclusion)) {
        return found;
      }
      const steps = (job.steps ?? []).map(({ name, conclusion }) => ({ name, conclusion }));
      const failedAt = steps.findIndex(({ conclusion }) => conclusion !== null && STEP_FAILED.has(conclusion));
      found.step = steps[failedAt]?.name ?? 'unknown';
      found.annotations = await jobAnnotations(github, repo, job.id).catch(() => []);
      const text = await log(job.id).catch(() => '');
      if (failedAt >= 0 && skippedTests(steps, failedAt)) {
        found.error = errorLine(text, found.step);
      } else {
        found.failures = failures(text);
      }
      return withFlaky(found, text);
    }),
  );
};
