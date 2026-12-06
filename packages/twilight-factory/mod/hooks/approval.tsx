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

const size = ({ files }: Approval) => {
  const plus = files.reduce((sum, file) => sum + file.additions, 0)
  const minus = files.reduce((sum, file) => sum + file.deletions, 0)
  return `${files.length} ${files.length === 1 ? 'file' : 'files'} · +${plus} −${minus}`
}

const ALSO_WAITING = 'Also waiting on you:'

// The title gives way to the size, so the size never wraps (#1098).
const titleLine = ({ Box, Text }: ElementTable, pr: Approval, prefix = '') => (
  <Box key={`#${pr.number}`} flexDirection="row" gap={2}>
    <Box flexShrink={1}>
      <Text wrap="truncate-end">{`${prefix}${pr.title}`}</Text>
    </Box>
    <Box flexShrink={0}>
      <Text dimColor={true}>{size(pr)}</Text>
    </Box>
  </Box>
)

// Atop the PR tab (#967): the draft's title line and URL, its summary, then the others. Kevin approves on GitHub,
// never here (#1100). Its files are on the Diff tab (#1093).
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
      {others.map(other => titleLine(ui, other, `  PR #${other.number}  `))}
      {body ? <Markdown text={body} /> : null}
    </Box>
  )
}
