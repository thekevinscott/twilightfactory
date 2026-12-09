// Whether main's head is the latest fix's code and that fix's own tests.yml run passed, so main needs no run of its own (#498).
import type { Octokit } from '@octokit/rest';
import { WORKFLOW } from './index.js';

// Finds fixes merged before #1808 retired the label.
const RUN_CI_LABEL = 'run-ci';

const split = (repo: string) => {
  const [owner = '', name = ''] = repo.split('/');
  return { owner, repo: name };
};

const treeOf = async (github: Octokit, repo: string, sha: string) => (await github.rest.git.getCommit({ ...split(repo), commit_sha: sha })).data.tree.sha;

// The latest fix is the most recently merged pull request labeled run-ci. Its merge commit has its branch's tree when
// the branch was up to date with main, so the branch's own full run tested main's code.
// Only run-ci pull requests: every closed one ran to megabytes, which once stalled `tf state` past 30s (#836). REST, not
// GraphQL, whose calls the throttle spaces a second apart.
export const fixPassed = async (github: Octokit, repo: string, head: string): Promise<boolean> => {
  const { data } = await github.rest.issues.listForRepo({
    ...split(repo),
    labels: RUN_CI_LABEL,
    state: 'closed',
    sort: 'updated',
    direction: 'desc',
    per_page: 20,
  });
  const [latest] = data
    .flatMap(({ number, pull_request }) => (pull_request?.merged_at ? [{ number, mergedAt: pull_request.merged_at }] : []))
    .sort((a, b) => b.mergedAt.localeCompare(a.mergedAt));
  if (!latest) {
    return false;
  }
  const fix = (await github.rest.pulls.get({ ...split(repo), pull_number: latest.number })).data.head.sha;
  const [fixTree, headTree] = await Promise.all([treeOf(github, repo, fix), treeOf(github, repo, head)]);
  if (fixTree !== headTree) {
    return false;
  }
  const runs = await github.rest.actions.listWorkflowRuns({ ...split(repo), workflow_id: WORKFLOW, head_sha: fix, per_page: 1 });
  const [run] = runs.data.workflow_runs;
  return run?.status === 'completed' && run.conclusion === 'success';
};

// How many commits `head` is past `base`, the last run's head.
export const commitsSince = async (github: Octokit, repo: string, base: string, head: string): Promise<number> =>
  base === head ? 0 : (await github.rest.repos.compareCommitsWithBasehead({ ...split(repo), basehead: `${base}...${head}` })).data.ahead_by;
