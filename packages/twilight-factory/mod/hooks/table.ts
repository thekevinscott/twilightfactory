import type { Issue } from '../types';

// The issue list is a table: the issue and its pull request's cell (#980). The issue cell keeps the row's key, `#N`; the
// PR's prefixes it. An epic's disclosure is drawn, never a cell (#1030).

export type Arrow = 'up' | 'down' | 'left' | 'right';
type Kind = 'issue' | 'pr';

const PR = 'pr:';

export const hasPullRequest = (issue: Issue) => issue.state === 'open' && (issue.pullRequests?.length ?? 0) > 0;

const DELIVERING = 'delivering';

// Its agent finished with commits and tf is opening the pull request, so the row never shows neither (#1316).
export const isDelivering = (issue: Issue) => issue.state === 'open' && issue.status === 'DELIVERING' && !hasPullRequest(issue);

// The PR cell names the pull request Enter on it opens (#997), and says when GitHub keeps it blocked (#1274).
export const pullRequestLabel = (issue: Issue) => {
  if (isDelivering(issue)) {
    return DELIVERING;
  }
  if (!hasPullRequest(issue)) {
    return '';
  }
  return issue.status === 'STUCK' ? `#${issue.pullRequests?.[0]} stuck` : `#${issue.pullRequests?.[0]}`;
};

// Only a top-level row opens: sub-issues are never expanded in turn.
export const isEpicRow = (issue: Issue, epic: number | undefined) => epic === undefined && (issue.subIssues?.length ?? 0) > 0;

export const prKey = (number: number) => `${PR}#${number}`;

const CLOSED = 'closed:';

// The row under an expanded epic that shows or hides its closed sub-issues (#1834).
export const closedToggleKey = (epic: number) => `${CLOSED}#${epic}`;

export const toggledEpic = (key: string | undefined) => (key?.startsWith(CLOSED) ? Number(key.slice(CLOSED.length + 1)) : undefined);

export const kindOf = (key: string): Kind => (key.startsWith(PR) ? 'pr' : 'issue');

// The row a cell sits on, by the issue cell's key.
export const rowOf = (key: string) => key.replace(/^pr:/, '');

export const cellKeys = (issue: Issue) => [`#${issue.number}`, ...(hasPullRequest(issue) ? [prKey(issue.number)] : [])];

// Left and right walk the row's cells. Up and down keep the column, to the nearest row that has that cell. Claude Code's
// ring moves by draw order, so it would walk the cells instead. The ring stays put at an edge.
export function tableMove(table: string[][], ringed: string | undefined, key: Arrow) {
  if (ringed === undefined) {
    return;
  }
  const at = table.findIndex(row => row.includes(ringed));
  const cells = table[at];
  if (!cells) {
    return;
  }
  const cell = cells.indexOf(ringed);
  if (key === 'left') {
    return cells[cell - 1] ?? ringed;
  }
  if (key === 'right') {
    return cells[cell + 1] ?? ringed;
  }
  const kind = kindOf(ringed);
  const step = key === 'down' ? 1 : -1;
  for (let row = at + step; row >= 0 && row < table.length; row += step) {
    const found = table[row]?.find(each => kindOf(each) === kind);
    if (found) {
      return found;
    }
  }
  return ringed;
}
