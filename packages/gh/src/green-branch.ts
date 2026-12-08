import type { Octokit } from '@octokit/rest';

// The branch that holds main's last green commit, which tf runs its loop from (#1698). A branch, not a tag: a fetch
// doesn't move a tag that moved.
export const GREEN_BRANCH = 'green';

const split = (repo: string) => {
  const [owner = '', name = ''] = repo.split('/');
  return { owner, repo: name };
};

// Fast-forwards the green branch to `sha`, or makes it. GitHub refuses a move that isn't a fast-forward.
// The ref is in the route, not a parameter: Octokit would send its slash as %2F.
export const moveGreenBranch = async (github: Octokit, repo: string, sha: string): Promise<void> => {
  try {
    await github.request(`PATCH /repos/{owner}/{repo}/git/refs/heads/${GREEN_BRANCH}`, { ...split(repo), sha, force: false });
  } catch (error) {
    if ((error as { status?: number }).status !== 422) {
      throw error;
    }
    await github.rest.git.createRef({ ...split(repo), ref: `refs/heads/${GREEN_BRANCH}`, sha });
  }
};
