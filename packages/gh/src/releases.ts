import type { Octokit } from '@octokit/rest';
import { lastCompletedRun, type Run, type TimedOut } from './index.js';
import { headSha } from './runs.js';

export interface ReleaseCandidate {
  // Main's head: main only moves on a passing train (#1810).
  sha: string;
  // Null when the repo has no release yet.
  since: { tag: string; commits: number; files: string[] } | null;
}

const split = (repo: string) => {
  const [owner = '', name = ''] = repo.split('/');
  return { owner, repo: name };
};

// Null while main's last completed run failed or main is untested. `latest` is the latest release's tag, null for none,
// from tf's copy of the releases: GitHub's latest release is never read (#3397). `completed` and `head` stand in for
// the reads with `main.completed_run` and `main.head` already heard. Under trains main is never tested: only a green
// train moves it (#1924).
export const releaseCandidate = async (
  github: Octokit,
  repo: string,
  latest: () => Promise<string | null>,
  completed?: () => Promise<Run | null>,
  head?: () => Promise<string>,
  trains = false,
  timedOut?: TimedOut,
): Promise<ReleaseCandidate | null> => {
  if (!trains) {
    const run = await (completed ?? (() => lastCompletedRun(github, repo, timedOut)))();
    if (run?.conclusion !== 'success') {
      return null;
    }
  }
  const sha = await (head ?? (() => headSha(github, repo)))();
  const tag = await latest();
  if (tag === null) {
    return { sha, since: null };
  }
  const { data } = await github.rest.repos.compareCommitsWithBasehead({ ...split(repo), basehead: `${tag}...${sha}` });
  return {
    sha,
    since: { tag, commits: data.ahead_by, files: (data.files ?? []).map(file => file.filename) },
  };
};

export const createRelease = async (github: Octokit, repo: string, tag: string, sha: string): Promise<string> => {
  const { data } = await github.rest.repos.createRelease({
    ...split(repo),
    tag_name: tag,
    target_commitish: sha,
    name: tag,
    generate_release_notes: true,
  });
  return data.html_url;
};
