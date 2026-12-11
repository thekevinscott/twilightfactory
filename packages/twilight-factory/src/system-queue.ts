import * as gh from 'twilight-gh';
import { agentIssues } from './agent-worktree.js';
import type { SystemIssue } from './system-view.js';

type GitHub = ReturnType<typeof gh.client>;

export const WAITING = 'waiting for the next train';

// Why an open pull request sits off every train, else WAITING.
export const queueReason = (pull: gh.OpenPull, conflicted: boolean, leftOut: Set<string>, regular: Set<number>) => {
  if (pull.draft) {
    return 'a draft';
  }
  if (pull.base !== 'main') {
    return `into ${pull.base}`;
  }
  if (conflicted) {
    return 'conflicts with main';
  }
  if (leftOut.has(pull.headSha)) {
    return 'left out of the last build';
  }
  if (!regular.has(pull.number)) {
    return 'held off the train';
  }
  return WAITING;
};

// Held only: tf's state read lists open issues, so the tab sends no issue read of its own.
export const agentWork = (cwd: string, held: GitHub, repo: string) =>
  (async () => {
    const agents = await agentIssues(cwd);
    return { agents, open: agents.length > 0 ? await gh.openIssues(held, repo) : [] };
  })().catch(() => ({ agents: [], open: [] }));

export const unpaired = ({ agents, open }: Awaited<ReturnType<typeof agentWork>>, paired: Set<number>): SystemIssue[] => {
  const worked = new Set(agents.map(({ issue }) => issue));
  return open
    .filter(({ number }) => worked.has(number) && !paired.has(number))
    .map(({ number, title, url }) => ({ number, title, url }))
    .toSorted((a, b) => a.number - b.number);
};
