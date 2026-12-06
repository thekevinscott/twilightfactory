import type { ElementTable } from 'claude-code'

import type { Approval, IssueDetail } from '../types'

// The draft's body opens with "Needs Kevin's approval: <what for>."; the rest is its summary, less the line linking
// the issue already open, so the pane's few rows go to the before/after.
const approvalSummary = ({ body }: Approval) =>
  body
    .trimStart()
    .split('\n')
    .slice(1)
    .filter(line => !/^(?:Fixes|Refs|Closes) #\d+\s*$/i.test(line))
    .join('\n')
    .trim()

const ALSO_WAITING = 'Also waiting on you:'

const titleLine = ({ Text }: ElementTable, pr: Approval, indent = '') => (
  <Text key={`#${pr.number}`} wrap="truncate-end">{`${indent}PR #${pr.number}  ${pr.title}`}</Text>
)

// Atop the PR tab (#967): the draft's number and title, then its URL, its summary, then the others. Kevin approves on GitHub,
// never here (#1100). Its files and size are on the Diff tab (#1093, #1101).
export const approvalView = (ui: ElementTable, { approvals = [] }: IssueDetail) => {
  const { Box, Markdown, Text } = ui
  const [pr, ...others] = approvals
  if (!pr) { return null }
  const body = approvalSummary(pr)
  return (
    <Box flexDirection="column">
      {titleLine(ui, pr)}
      <Text dimColor={true}>{pr.url}</Text>
      {others.length > 0 ? <Text dimColor={true}>{ALSO_WAITING}</Text> : null}
      {others.map(other => titleLine(ui, other, '  '))}
      {body ? <Markdown text={body} /> : null}
    </Box>
  )
}
