import type { AgentInfo, ElementTable, UiPressArgument } from 'claude-code'

import type { Opened } from '../types'
import { approvalView } from './approval'
import { BACK, byline } from './format'

// The issue's agent works in the issue's worktree, as tf's do, or was started as `issue #N`.
export const owns =
  (issue: number) =>
  ({ cwd, description }: AgentInfo) =>
    cwd.endsWith(`/.worktrees/issue-${issue}`) || description === `issue #${issue}`

const START_AGENT = 'start agent'

const AGENT_HINT = ' · Enter agent session'

interface Presses {
  back: () => unknown
  startHere: () => unknown
  enter: () => unknown
  press: (e: UiPressArgument) => Promise<unknown>
}

export const issueView = (ui: ElementTable, shownIssue: Opened, agent: AgentInfo | undefined, { back, startHere, enter, press }: Presses) => {
  const { Box, Button, Markdown, Text } = ui
  const { number, issue: detail, error } = shownIssue
  return (
    <Box flexDirection="column">
      <Box flexDirection="row" gap={2}>
        <Button key="back" plain={true} onPress={back}>
          <Text dimColor={true}>{BACK}</Text>
        </Button>
        <Button key="start-agent" plain={true} hotkey="a" onPress={startHere}>{START_AGENT}</Button>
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
        <Text dimColor={!error} color={error ? 'error' : undefined}>{error ?? `#${number} loading…`}</Text>
      )}
    </Box>
  )
}
