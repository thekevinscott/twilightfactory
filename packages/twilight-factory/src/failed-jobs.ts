import * as gh from 'twilight-gh';
import type { GitHub } from './implementors/action.js';
import { storedJobLogs } from './job-logs.js';

// A code block, so Markdown leaves the `>` in each test's name alone.
const testLines = (tests: string[]) =>
  tests.length === 0 ? [] : ['  - Failing tests:', ...['```', ...tests.flatMap(test => test.split('\n')), '```'].map(line => `    ${line}`)];

const jobLines = (jobs: gh.FailedJob[], annotated: gh.JobAnnotations[]) =>
  annotated.map(({ job, conclusion, annotations }) => {
    const failed = jobs.find(({ name }) => name === job);
    const step = failed ? `, in step \`${failed.step}\`${failed.testsRan ? '' : ' before its tests ran'}` : '';
    const error = failed?.error ? `: ${failed.error}` : '';
    return [`- ${job}: ${conclusion}${step}${error}`, ...annotations.map(message => `  - ${message}`), ...testLines(failed?.failingTests ?? [])].join('\n');
  });

// A failed lookup only costs the job list: the run's URL still points at its logs. `cwd` is the checkout with the store.
export const failedJobsSection = async (cwd: string, github: GitHub, repo: string, runId: number): Promise<string[]> => {
  const [jobs, annotated] = await Promise.all([
    gh.failedJobs(github, repo, runId, storedJobLogs(cwd, github, repo)).catch(() => []),
    gh.failedJobAnnotations(github, repo, runId).catch(() => []),
  ]);
  return annotated.length > 0 ? ['Failed jobs:', ...jobLines(jobs, annotated)] : [];
};
