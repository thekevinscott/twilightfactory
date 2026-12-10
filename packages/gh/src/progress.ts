import type { Octokit } from '@octokit/rest';

export interface TestsProgress {
  done: number;
  total: number;
  failed: string[];
  // A failed test's first message line by its name, when its reporter sent one (#2725).
  messages?: Record<string, string>;
}

const PROGRESS_CHECK = /^tests progress(?: \(\d+\/\d+\))?$/;

const split = (repo: string) => {
  const [owner = '', name = ''] = repo.split('/');
  return { owner, repo: name };
};

// A tests run reports `tests progress` on its head commit, or one `tests progress (<k>/<n>)` per shard, titled
// `<done>/<total>`, its summary the failed tests' names, one per line, each with its first message line indented under it
// (#1024, #2357, #2725). Undefined until one has reported.
export const testsProgress = async (github: Octokit, repo: string, sha: string): Promise<TestsProgress | undefined> => {
  const { data } = await github.rest.checks.listForRef({ ...split(repo), ref: sha, per_page: 100 });
  return progressOf(data.check_runs);
};

// A summary line is a failed test's name; an indented one under it is that test's first message line.
const readSummary = (summary: string, failed: string[], messages: Record<string, string>) => {
  const lines = summary.split('\n');
  for (const line of lines) {
    const text = line.trim();
    const last = failed.at(-1);
    if (text === '') {
      continue;
    }
    if (/^\s/.test(line) && last !== undefined) {
      messages[last] ??= text;
    } else {
      failed.push(text);
    }
  }
};

export const progressOf = (checkRuns: { name: string; output: { title?: string | null; summary?: string | null } }[]): TestsProgress | undefined => {
  const shards = checkRuns.filter(({ name }) => PROGRESS_CHECK.test(name));
  if (shards.length === 0) {
    return undefined;
  }
  const progress: TestsProgress = { done: 0, total: 0, failed: [] };
  const messages: Record<string, string> = {};
  for (const { output } of shards) {
    const [done = 0, total = 0] = (output.title ?? '').split('/').map(Number);
    progress.done += Number.isFinite(done) ? done : 0;
    progress.total += Number.isFinite(total) ? total : 0;
    readSummary(output.summary ?? '', progress.failed, messages);
  }
  return Object.keys(messages).length > 0 ? { ...progress, messages } : progress;
};
