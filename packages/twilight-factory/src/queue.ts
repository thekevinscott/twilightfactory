import * as gh from 'twilight-gh';

type GitHub = ReturnType<typeof gh.client>;

const OVERLAP_MS = 5 * 60_000;

export interface QueuePull {
  openedAt: string;
  closedAt: string | null;
  mergedAt: string | null;
}

// The pull requests open at any time since `since`, for the analytics tab's queue chart (#3245). tf's own train, split
// and fork branches are no part of the queue. Screen-only: it keeps what it read, so each later read pages back only to
// the newest update it holds, and a restart reads the window again.
export const queueReader = (gitHub: () => Promise<{ github: GitHub; repo: string }>) => {
  const held = new Map<number, gh.PullRequestSpan>();
  let newest: string | undefined;
  return async (since: string): Promise<QueuePull[]> => {
    const { github, repo } = await gitHub();
    // A few minutes back, for an update GitHub listed after a page already read had passed its place.
    const overlap = newest === undefined ? since : new Date(Date.parse(newest) - OVERLAP_MS).toISOString();
    const read = await gh.pullRequestsUpdatedSince(github, repo, overlap > since ? overlap : since);
    for (const span of read) {
      held.set(span.number, span);
      newest = newest === undefined || span.updatedAt > newest ? span.updatedAt : newest;
    }
    return [...held.values()]
      .filter(({ head, closedAt }) => !gh.isTrainBranch(head) && (closedAt === null || closedAt >= since))
      .map(({ createdAt, closedAt, mergedAt }) => ({ openedAt: createdAt, closedAt, mergedAt }));
  };
};
