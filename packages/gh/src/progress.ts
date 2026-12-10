import type { Octokit } from '@octokit/rest';

export interface TestsProgress {
  done: number;
  total: number;
  failed: string[];
}

const PROGRESS_CHECK = /^tests progress(?: \(\d+\/\d+\))?$/;

const split = (repo: string) => {
  const [owner = '', name = ''] = repo.split('/');
  return { owner, repo: name };
};

// A tests run reports `tests progress` on its head commit, or one `tests progress (<k>/<n>)` per shard, titled
// `<done>/<total>`, its summary the failed tests' names, one per line (#1024, #2357). Undefined until one has reported.
export const testsProgress = async (github: Octokit, repo: string, sha: string): Promise<TestsProgress | undefined> => {
  const { data } = await github.rest.checks.listForRef({ ...split(repo), ref: sha, per_page: 100 });
  return progressOf(data.check_runs);
};

export const progressOf = (checkRuns: { name: string; output: { title?: string | null; summary?: string | null } }[]): TestsProgress | undefined => {
  const shards = checkRuns.filter(({ name }) => PROGRESS_CHECK.test(name));
  if (shards.length === 0) {
    return undefined;
  }
  const progress: TestsProgress = { done: 0, total: 0, failed: [] };
  for (const { output } of shards) {
    const [done = 0, total = 0] = (output.title ?? '').split('/').map(Number);
    progress.done += Number.isFinite(done) ? done : 0;
    progress.total += Number.isFinite(total) ? total : 0;
    progress.failed.push(
      ...(output.summary ?? '')
        .split('\n')
        .map(line => line.trim())
        .filter(line => line !== ''),
    );
  }
  return progress;
};
