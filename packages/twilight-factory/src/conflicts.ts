import * as gh from "twilight-gh";
import { NEEDS_APPROVAL, pullRequestDetails } from "twilight-gh";

type GitHub = ReturnType<typeof gh.client>;

export interface ConflictReactions {
  show: (conflicted: number[], inReview: number[], awaiting: number[]) => void;
}

const sorted = (numbers: number[]) => numbers.toSorted((a, b) => a - b).join(",");

// The issues closed by the conflicting pull requests, those closed by any open one (draft or not),
// and those closed by a draft that waits on Kevin's approval.
// Polls report every time; GitHub is asked again only when a set changes.
export const conflictedIssues = (
  github: GitHub,
  repo: string,
  onIssues: ConflictReactions["show"],
  onError: (error: unknown) => void,
) => {
  let shown: string | undefined;
  return (conflicting: number[], open: number[] = [], drafts: number[] = []) => {
    const key = `${sorted(conflicting)}|${sorted(open)}|${sorted(drafts)}`;
    if (key === shown) { return; }
    shown = key;
    const pulls = [...new Set([...conflicting, ...open, ...drafts])];
    pullRequestDetails(github, repo, pulls).then(details => {
      if (key !== shown) { return; }
      const conflicted = details.filter(pr => conflicting.includes(pr.number)).flatMap(pr => pr.closes);
      const awaiting = details
        .filter(pr => drafts.includes(pr.number) && pr.body.trimStart().startsWith(NEEDS_APPROVAL))
        .flatMap(pr => pr.closes);
      onIssues(conflicted, details.flatMap(pr => pr.closes), awaiting);
    }, onError);
  };
};

// For the screen only: the pull request machine starts the agent on a conflict (#782).
// Each pass reads which open pull requests conflict now, so a conflict that arose while tf was down counts too.
export const conflictPass = (github: GitHub, repo: string, { show }: ConflictReactions, onError: (error: unknown) => void) => {
  const showIssues = conflictedIssues(github, repo, show, onError);
  // Screen-only: a pull request GitHub has not computed yet keeps the mark it last showed.
  let shown = new Set<number>();
  return async () => {
    const { conflicted, unknown, open, drafts } = await gh.openMergeability(github, repo);
    shown = new Set([...conflicted.map(pr => pr.number), ...unknown.filter(number => shown.has(number))]);
    showIssues([...shown], open, drafts);
  };
};
