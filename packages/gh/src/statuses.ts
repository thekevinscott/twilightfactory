import type { Octokit } from "@octokit/rest";
import { type Kind, startRun, WORKFLOW } from "./index.js";

// tf sets this on main's head right after it dispatches tests there.
export const TESTS_STATUS = "tf/tests";

// GitHub can take a few seconds to list a dispatched run, so a head marked this recently is not dispatched again.
// Past it with the state still GO, the dispatch was lost.
const DISPATCH_GRACE = 5 * 60 * 1000;

const split = (repo: string) => {
  const [owner = "", name = ""] = repo.split("/");
  return { owner, repo: name };
};

// When tf last dispatched tests on `sha`, if it ever did.
export const testsDispatchedAt = async (github: Octokit, repo: string, sha: string): Promise<Date | undefined> => {
  const { data } = await github.rest.repos.listCommitStatusesForRef({ ...split(repo), ref: sha, per_page: 100 });
  const status = data.find(({ context }) => context === TESTS_STATUS);
  return status ? new Date(status.created_at) : undefined;
};

export const markTestsDispatched = async (github: Octokit, repo: string, sha: string, kind: Kind): Promise<void> => {
  await github.rest.repos.createCommitStatus({
    ...split(repo),
    sha,
    state: "pending",
    context: TESTS_STATUS,
    description: `tf dispatched ${WORKFLOW} (${kind})`,
  });
};

// Dispatches tests on main and marks `sha`, unless tf marked it within the grace.
export const dispatchOnce = async (github: Octokit, dispatcher: Octokit, repo: string, sha: string, kind: Kind): Promise<void> => {
  const marked = await testsDispatchedAt(github, repo, sha);
  if (marked !== undefined && Date.now() - marked.getTime() < DISPATCH_GRACE) {
    return;
  }
  await startRun(dispatcher, repo, kind);
  await markTestsDispatched(github, repo, sha, kind);
};
