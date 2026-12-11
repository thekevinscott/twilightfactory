import type { AgentRow } from './agent-table.js';
import { branchIssue } from './agent-worktree.js';

export interface Refusal {
  kind: string;
  text: string;
}

const parseRefusal = (json: string | null): Refusal | undefined => {
  try {
    return json ? (JSON.parse(json) as Refusal) : undefined;
  } catch {
    return undefined;
  }
};

// Why Claude Code last refused each issue's agent, from its worktree's state files; the issue's own over its pull request's (#1293).
export const refusalsOf = (rows: AgentRow[]) => {
  const found = new Map<number, Refusal>();
  for (const row of [...rows.filter(({ kind }) => kind === 'pr'), ...rows.filter(({ kind }) => kind === 'agent')]) {
    const issue = branchIssue(row.worktree);
    const refusal = parseRefusal(row.refusal);
    if (issue && refusal) {
      found.set(issue, refusal);
    }
  }
  return found;
};
