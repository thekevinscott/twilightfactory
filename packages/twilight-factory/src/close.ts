import * as gh from 'twilight-gh';
import { signedIn } from './state.js';

// Closes the pull requests first: a failure leaves the issue open, where Kevin can press x again (#1057).
// The open one on the issue's branch closes too, so `tf close <issue>` needs no pull request named (#1624).
export const closeIssue = async (cwd: string, number: number, pullRequests: number[], connect: typeof signedIn = signedIn) => {
  const { github, repo } = await connect(cwd);
  const onBranch = (await gh.branchPullRequests(github, repo, `issue-${number}`)).filter(({ closed }) => !closed).map(pr => pr.number);
  const toClose = new Set([...pullRequests, ...onBranch]);
  for (const pr of toClose) {
    await gh.closePullRequest(github, repo, pr);
  }
  await gh.closeUnplanned(github, repo, number);
};
