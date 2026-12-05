import type { Issue } from '../types'

// The issue list is a table: an epic's disclosure cell, the issue, and its pull request's cell (#980). The issue cell
// keeps the row's key, `#N`; the others prefix it.

export type Arrow = 'up' | 'down' | 'left' | 'right'
type Kind = 'open' | 'issue' | 'pr'

const OPEN = 'open:'
const PR = 'pr:'

export const hasPullRequest = (issue: Issue) => issue.state === 'open' && (issue.pullRequests?.length ?? 0) > 0

// The PR cell names the pull request Enter on it opens (#997).
export const pullRequestLabel = (issue: Issue) => (hasPullRequest(issue) ? `#${issue.pullRequests?.[0]}` : '')

// Only a top-level row opens: sub-issues are never expanded in turn.
export const isEpicRow = (issue: Issue, epic: number | undefined) => epic === undefined && (issue.subIssues?.length ?? 0) > 0

export const openKey = (number: number) => `${OPEN}#${number}`
export const prKey = (number: number) => `${PR}#${number}`

export const kindOf = (key: string): Kind => {
  if (key.startsWith(OPEN)) { return 'open' }
  return key.startsWith(PR) ? 'pr' : 'issue'
}

// The row a cell sits on, by the issue cell's key.
export const rowOf = (key: string) => key.replace(/^(?:open|pr):/, '')

export const cellKeys = (issue: Issue, epic: number | undefined) => [
  ...(isEpicRow(issue, epic) ? [openKey(issue.number)] : []),
  `#${issue.number}`,
  ...(hasPullRequest(issue) ? [prKey(issue.number)] : []),
]

// Left and right walk the row's cells. Up and down keep the column, to the nearest row that has that cell. Claude Code's
// ring moves by draw order, so it would walk the cells instead. The ring stays put at an edge.
export function tableMove(table: string[][], ringed: string | undefined, key: Arrow) {
  if (ringed === undefined) { return }
  const at = table.findIndex(row => row.includes(ringed))
  const cells = table[at]
  if (!cells) { return }
  const cell = cells.indexOf(ringed)
  if (key === 'left') { return cells[cell - 1] ?? ringed }
  if (key === 'right') { return cells[cell + 1] ?? ringed }
  const kind = kindOf(ringed)
  const step = key === 'down' ? 1 : -1
  for (let row = at + step; row >= 0 && row < table.length; row += step) {
    const found = table[row]?.find(each => kindOf(each) === kind)
    if (found) { return found }
  }
  return ringed
}
