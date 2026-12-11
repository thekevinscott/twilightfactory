import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { promisify } from 'node:util';
import * as gh from 'twilight-gh';

// A pr-tests.yml run takes minutes; one that never ends must not hold its ref and its command forever.
const WAIT_MS = 30 * 60 * 1000;

const git = (cwd: string, ...args: string[]) => promisify(execFile)('git', args, { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });

// The runs list's GH, on tf's slow poll: the runs sync and every waiting `tf test` share its one read (#2932). A new
// sign-in gets a new one.
export const testWatch = (onError: (error: unknown) => void) => {
  let source: { github: ReturnType<typeof gh.client>; repo: string; events: gh.GH } | undefined;
  return {
    events: ({ github, repo }: { github: ReturnType<typeof gh.client>; repo: string }, interval: number) => {
      if (source?.github !== github || source.repo !== repo) {
        void source?.events.stop();
        source = { github, repo, events: new gh.GH({ github, repo, interval, onError }) };
      }
      return source.events;
    },
    stop: () => {
      void source?.events.stop();
      source = undefined;
    },
  };
};

export interface TestResult {
  conclusion: string;
  url: string;
  failures: string[];
}

interface Remote {
  cwd: string;
  github: ReturnType<typeof gh.client>;
  repo: string;
  events: gh.GH;
}

// `tf test`: pushes `sha` to a throwaway ref, runs pr-tests.yml there with the vitest `args`, hears its end from the
// loop's gh watch and deletes the ref. These runs are not on main, so no machine reads them.
export const testRemotely = async ({ cwd, github, repo, events }: Remote, sha: string, args: string[], waitMs = WAIT_MS): Promise<TestResult> => {
  const ref = `${gh.TEST_REF_PREFIX}${sha.slice(0, 12)}-${randomBytes(3).toString('hex')}`;
  await git(cwd, 'push', '-q', 'origin', `${sha}:refs/heads/${ref}`);
  let stop: () => void = () => undefined;
  try {
    const id = await gh.dispatchTests(github, repo, ref, args);
    // After the dispatch: the watch's first poll comes at once, and the run must already be listed for it.
    const run = await new Promise<gh.TestRun | undefined>(resolve => {
      const timer = setTimeout(() => resolve(undefined), waitMs);
      stop = events.on('test_run.completed', ({ data }) => {
        if (id === undefined ? data.branch !== ref : data.id !== id) {
          return;
        }
        clearTimeout(timer);
        resolve(data);
      });
    });
    if (!run) {
      throw new Error(`no ${gh.PR_WORKFLOW} run on ${ref} ended within ${waitMs / 60_000} minutes`);
    }
    return { conclusion: run.conclusion, url: run.url, failures: run.failures };
  } finally {
    stop();
    await git(cwd, 'push', '-q', 'origin', '--delete', ref).catch(() => undefined);
  }
};

export const testReport = ({ conclusion, url, failures }: TestResult) =>
  [`tf test: ${conclusion === 'success' ? 'passed' : conclusion || 'failed'}: ${url}`, ...failures].join('\n');

// For a loop that predates POST /test, or none: the command dispatches and watches the run itself (#1873).
export const testWithoutLoop = async (cwd: string, sha: string, args: string[]): Promise<TestResult> => {
  const [{ githubToken }, { githubRepo }, { timing }] = await Promise.all([import('./token.js'), import('./github-repo.js'), import('./config.js')]);
  const token = await githubToken(({ userCode, verificationUri }) => {
    process.stderr.write(`sign in to GitHub: enter ${userCode} at ${verificationUri}\n`);
  });
  const repo = await githubRepo(cwd);
  const github = gh.client(token);
  const events = new gh.GH({
    github,
    repo,
    interval: (await timing(cwd)).poll,
    onError: error => process.stderr.write(`tf: tests: ${error instanceof Error ? error.message : String(error)}\n`),
  });
  try {
    return await testRemotely({ cwd, github, repo, events }, sha, args);
  } finally {
    void events.stop();
  }
};
