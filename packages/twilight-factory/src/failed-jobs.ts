import * as gh from 'twilight-gh';
import type { GitHub } from './implementors/action.js';
import { runAnnotations } from './run-annotations.js';

// A code block, so Markdown leaves the `>` in each test's name alone.
const testLines = (tests: string[]) =>
  tests.length === 0 ? [] : ['  - Failing tests:', ...['```', ...tests.flatMap(test => test.split('\n')), '```'].map(line => `    ${line}`)];

const jobLines = (jobs: gh.FailedJob[], annotated: Map<string, string[]>) =>
  jobs.map(({ name, conclusion, step, testsRan, error, failingTests }) => {
    const where = `, in step \`${step}\`${testsRan ? '' : ' before its tests ran'}`;
    const why = error ? `: ${error}` : '';
    return [`- ${name}: ${conclusion}${where}${why}`, ...(annotated.get(name) ?? []).map(message => `  - ${message}`), ...testLines(failingTests ?? [])].join(
      '\n',
    );
  });

// A failed lookup only costs the job list: the run's URL still points at its logs. The annotations come from tf's copy
// of the run in the checkout `cwd` (#3394); without one, the jobs go without them.
export const failedJobsSection = async (github: GitHub, repo: string, runId: number, cwd?: string): Promise<string[]> => {
  const [jobs, annotated] = await Promise.all([
    gh.failedJobs(github, repo, runId).catch(() => []),
    cwd === undefined ? new Map<string, string[]>() : runAnnotations(cwd, runId).catch(() => new Map<string, string[]>()),
  ]);
  return jobs.length > 0 ? ['Failed jobs:', ...jobLines(jobs, annotated)] : [];
};
