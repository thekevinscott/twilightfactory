import type { Octokit } from '@octokit/rest';

const markReadyMutation = `
mutation MarkPullRequestReady($pullRequestId: ID!) {
  markPullRequestReadyForReview(input: { pullRequestId: $pullRequestId }) {
    pullRequest { number }
  }
}`;

export const markReady = async (github: Octokit, nodeId: string): Promise<void> => {
  await github.graphql(markReadyMutation, { pullRequestId: nodeId });
};
