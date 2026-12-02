import * as gh from "twilight-gh";
import { conflictedIssues } from "./conflict-resolver.js";

type GitHub = ReturnType<typeof gh.client>;

// Marks the head tf started a resolver at, so no later pass or restart starts another there. A push makes a new head.
export const tried = (sha: string) => `<!-- tf:conflict-resolver ${sha} -->`;

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export interface ConflictReactions {
  start: (pr: gh.ConflictedPullRequest) => Promise<void>;
  show: (conflicted: number[], inReview: number[], awaiting: number[]) => void;
}

// True when this call marked the head, so the caller starts the one resolver there.
const claim = async (github: GitHub, repo: string, pr: gh.ConflictedPullRequest) => {
  if ((await gh.issueComments(github, repo, pr.number)).some(body => body.includes(tried(pr.headSha)))) { return false; }
  await gh.commentOnIssue(github, repo, pr.number, `tf started the conflict resolver at ${pr.headSha}.\n\n${tried(pr.headSha)}`);
  return true;
};

const resolve = async (github: GitHub, repo: string, pr: gh.ConflictedPullRequest, start: ConflictReactions["start"]) => {
  if (await claim(github, repo, pr)) { await start(pr); }
};

// For a screen that isn't tf's own: marks each conflicting head no resolver has been started at, and returns those.
export const claimConflicts = async (github: GitHub, repo: string) => {
  const { conflicted } = await gh.openMergeability(github, repo);
  const claimed: gh.ConflictedPullRequest[] = [];
  for (const pr of conflicted) {
    if (await claim(github, repo, pr)) { claimed.push(pr); }
  }
  return claimed;
};

// Each pass reads which open pull requests conflict now, so a conflict that arose while tf was down counts too.
export const conflictPass = (github: GitHub, repo: string, { start, show }: ConflictReactions, onError: (error: unknown) => void) => {
  const showIssues = conflictedIssues(github, repo, show, onError);
  // Screen-only: a pull request GitHub has not computed yet keeps the mark it last showed.
  let shown = new Set<number>();
  return async () => {
    const { conflicted, unknown, open, drafts } = await gh.openMergeability(github, repo);
    shown = new Set([...conflicted.map(pr => pr.number), ...unknown.filter(number => shown.has(number))]);
    showIssues([...shown], open, drafts);
    for (const pr of conflicted) {
      await resolve(github, repo, pr, start).catch((error: unknown) => {
        if (gh.isRateLimit(error)) { throw error; }
        onError(new Error(`conflict resolver on #${pr.number}: ${message(error)}`));
      });
    }
  };
};
