import type { AgentInfo, ElementTable, UiPressArgument } from 'claude-code'

import type { Issue, IssueDetail, Opened, Tab } from '../types'
import { approvalView } from './approval'
import { FAILED } from './failure'
import { byline, DIFF_TAB, diffColor } from './format'
import { issueBranch } from './worktree'

// The issue's agent works in the issue's worktree, as tf's do, or its description names the issue.
// An agent the orchestrator starts reports the session's folder as its cwd, whatever worktree it works in (#685).
export const owns =
  (issue: number) =>
  ({ cwd, description }: Pick<AgentInfo, 'cwd' | 'description'>) =>
    cwd.endsWith(`/.worktrees/${issueBranch(issue)}`) || new RegExp(`(?:#|\\bissue[- ]?)${issue}(?!\\d)`, 'i').test(description)

const LIVE = new Set(['pending', 'running', 'waiting'])

// An agent can usefully start on an open issue with none at work on it and no open pull request that closes it:
// tf's pull-request machine starts the agents on those (#938).
export const startable = (issues: Issue[], number: number, agents: AgentInfo[]) => {
  const issue = [...issues, ...issues.flatMap(top => top.subIssues ?? [])].find(listed => listed.number === number)
  const working = agents.some(agent => owns(number)(agent) && LIVE.has(agent.status))
  return issue?.state === 'open' && (issue.pullRequests ?? []).length === 0 && !working
}

const START_AGENT = 'start agent'

const AGENT_HINT = ' · Enter agent session'

const ESC_HINT = 'Esc back'

interface Presses {
  // Undefined when no agent can usefully start.
  startHere?: () => unknown
  back: () => unknown
  enter: () => unknown
  press: (e: UiPressArgument) => Promise<unknown>
  pick: (tab: Tab) => unknown
}

// The agent's log: where it works, and its newest rows.
export interface AgentLog {
  worktree: string
  rows: string[]
}

// The PR tab also carries the drafts waiting on Kevin's approval (#967), so it shows when there are any.
const prNumber = ({ pullRequest, approvals = [] }: IssueDetail) => pullRequest?.number ?? approvals[0]?.number

const tabs = (detail: IssueDetail, agent: AgentInfo | undefined) => [
  { tab: 'issue' as Tab, label: 'Issue', hotkey: '1' },
  ...(prNumber(detail) ? [{ tab: 'pr' as Tab, label: `PR #${prNumber(detail)}`, hotkey: '2' }] : []),
  ...(detail.pullRequest ? [{ tab: 'diff' as Tab, label: 'Diff', hotkey: '3' }] : []),
  ...(agent ? [{ tab: 'agent' as Tab, label: 'Agent log', hotkey: '4' }] : []),
]

type Comment = IssueDetail['comments'][number]

const commentViews = ({ Box, Markdown, Text }: ElementTable, comments: Comment[]) =>
  comments.map(({ author, createdAt, body }) => (
    <Box key={`${author}-${createdAt}`} flexDirection="column" marginTop={1}>
      <Text bold={true}>{`${author} ${createdAt.slice(0, 10)}`}</Text>
      <Markdown text={body} />
    </Box>
  ))

const NO_AGENT = 'No agent on this issue.'
const NO_LOG = 'Nothing logged yet.'
const NO_PR = 'No pull request on this issue.'

const agentTab = ({ Box, Text }: ElementTable, log: AgentLog | undefined) => {
  if (!log) { return <Text dimColor={true}>{NO_AGENT}</Text> }
  return (
    <Box flexDirection="column">
      <Text dimColor={true}>{log.worktree}</Text>
      {log.rows.length === 0 ? <Text dimColor={true}>{NO_LOG}</Text> : null}
      {log.rows.map((row, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: log rows repeat, and their order is their identity.
        <Text key={`log-${index}`} wrap="truncate-end">{row || ' '}</Text>
      ))}
    </Box>
  )
}

const diffTab = ({ Box, Text }: ElementTable, diff: string[]) => {
  const shown = diff.slice(0, DIFF_TAB)
  return (
    <Box flexDirection="column">
      {shown.map((line, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a diff's lines repeat, and their order is their identity.
        <Text key={`diff-${index}`} color={diffColor(line)} wrap="truncate-end">{line || ' '}</Text>
      ))}
      {diff.length > shown.length ? <Text dimColor={true}>{`${diff.length - shown.length} more lines on GitHub`}</Text> : null}
    </Box>
  )
}

// The drafts waiting on Kevin's approval, then the pull request on the issue's branch.
const prTab = (ui: ElementTable, detail: IssueDetail, shownIssue: Opened, press: Presses['press']) => {
  const { Box, Markdown, Text } = ui
  const pr = detail.pullRequest
  return (
    <Box flexDirection="column">
      {approvalView(ui, detail, shownIssue, press)}
      {pr ? (
        <Box flexDirection="column">
          <Text dimColor={true}>{pr.url}</Text>
          <Markdown text={pr.body || '_No description._'} />
          {commentViews(ui, pr.comments)}
        </Box>
      ) : null}
    </Box>
  )
}

const tabView = (ui: ElementTable, tab: Tab, detail: IssueDetail, shownIssue: Opened, log: AgentLog | undefined, press: Presses['press']) => {
  const { Box, Markdown, Text } = ui
  const pr = detail.pullRequest
  if (tab === 'agent') { return agentTab(ui, log) }
  if (tab === 'pr' && prNumber(detail)) { return prTab(ui, detail, shownIssue, press) }
  if ((tab === 'pr' || tab === 'diff') && !pr) { return <Text dimColor={true}>{NO_PR}</Text> }
  if (tab === 'diff' && pr) { return diffTab(ui, pr.diff) }
  return (
    <Box flexDirection="column">
      <Markdown text={detail.body || '_No description._'} />
      {commentViews(ui, detail.comments)}
    </Box>
  )
}

export const issueView = (ui: ElementTable, shownIssue: Opened, agent: AgentInfo | undefined, log: AgentLog | undefined, { startHere, back, enter, press, pick }: Presses) => {
  const { Box, Button, Text } = ui
  const { number, issue: detail, failure, tab = 'issue' } = shownIssue
  return (
    <Box flexDirection="column">
      <Box flexDirection="row" gap={2}>
        {/* Before start agent, so Down from start agent reaches the agent's row (#884). */}
        <Button key="back" plain={true} onPress={back}>
          <Text dimColor={true}>{ESC_HINT}</Text>
        </Button>
        {startHere ? (
          <Button key="start-agent" plain={true} hotkey="a" onPress={startHere}>
            {START_AGENT}
          </Button>
        ) : null}
        {detail?.closingPullRequest ? <Text>{detail.closingPullRequest}</Text> : null}
      </Box>
      {agent ? (
        <Button key="agent" plain={true} onPress={enter}>
          <Text>{`agent · ${agent.status}`}</Text>
          <Text dimColor={true}>{AGENT_HINT}</Text>
        </Button>
      ) : null}
      {detail ? (
        <Box flexDirection="column">
          <Text bold={true}>{`#${detail.number} ${detail.title}`}</Text>
          <Text dimColor={true}>{byline(detail)}</Text>
          <Box flexDirection="row" gap={2}>
            {tabs(detail, agent).map(({ tab: each, label, hotkey }) => (
              <Button key={`tab-${each}`} plain={true} hotkey={hotkey} onPress={() => pick(each)}>
                <Text bold={each === tab} dimColor={each !== tab}>{label}</Text>
              </Button>
            ))}
          </Box>
          {tabView(ui, tab, detail, shownIssue, log, press)}
        </Box>
      ) : (
        <Text dimColor={!failure} color={failure ? 'error' : undefined}>{failure ? `tf ${FAILED[failure]}` : `#${number} loading…`}</Text>
      )}
    </Box>
  )
}
