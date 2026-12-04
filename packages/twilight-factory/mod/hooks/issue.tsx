import type { AgentInfo, ElementTable, UiPressArgument } from 'claude-code'

import type { Opened } from '../types'
import { approvalView } from './approval'
import { FAILED } from './failure'
import { byline } from './format'
import { issueBranch } from './worktree'

// The issue's agent works in the issue's worktree, as tf's do, or its description names the issue.
// An agent the orchestrator starts reports the session's folder as its cwd, whatever worktree it works in (#685).
export const owns =
  (issue: number) =>
  ({ cwd, description }: AgentInfo) =>
    cwd.endsWith(`/.worktrees/${issueBranch(issue)}`) || new RegExp(`(?:#|\\bissue[- ]?)${issue}(?!\\d)`, 'i').test(description)

const START_AGENT = 'start agent'

const AGENT_HINT = ' · Enter agent session'

const ESC_HINT = 'Esc back'

interface Presses {
  startHere: () => unknown
  back: () => unknown
  enter: () => unknown
  press: (e: UiPressArgument) => Promise<unknown>
}

export const issueView = (ui: ElementTable, shownIssue: Opened, agent: AgentInfo | undefined, { startHere, back, enter, press }: Presses) => {
  const { Box, Button, Markdown, Text } = ui
  const { number, issue: detail, failure } = shownIssue
  return (
    <Box flexDirection="column">
      <Box flexDirection="row" gap={2}>
        {/* Before start agent, so Down from start agent reaches the agent's row (#884). */}
        <Button key="back" plain={true} onPress={back}>
          <Text dimColor={true}>{ESC_HINT}</Text>
        </Button>
        <Button key="start-agent" plain={true} hotkey="a" onPress={startHere}>{START_AGENT}</Button>
        {detail?.pullRequest ? <Text>{detail.pullRequest}</Text> : null}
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
          {approvalView(ui, detail, shownIssue, press)}
          <Markdown text={detail.body || '_No description._'} />
          {detail.comments.map(({ author, createdAt, body }) => (
            <Box key={`${author}-${createdAt}`} flexDirection="column" marginTop={1}>
              <Text bold={true}>{`${author} ${createdAt.slice(0, 10)}`}</Text>
              <Markdown text={body} />
            </Box>
          ))}
        </Box>
      ) : (
        <Text dimColor={!failure} color={failure ? 'error' : undefined}>{failure ? `tf ${FAILED[failure]}` : `#${number} loading…`}</Text>
      )}
    </Box>
  )
}
