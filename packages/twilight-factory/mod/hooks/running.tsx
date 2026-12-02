import type { ElementTable, EngineInterface, UiPressArgument } from 'claude-code'

import type { Running } from '../types'

const LIVE = new Set(['pending', 'running', 'waiting'])

// Agents run inside Claude Code, so the status row shows this session's subagents that have not ended, as tf's shows its fixer.
export async function liveAgents($: EngineInterface): Promise<Running[]> {
  return (await $.agent.list()).filter(agent => agent.kind === 'local_agent' && LIVE.has(agent.status)).map(({ id, description }) => ({ id, description }))
}

export const runningButtons = ({ Button, Text }: ElementTable, live: Running[], watch: (press: UiPressArgument) => void) =>
  live.map(({ id, description }) => (
    <Button key={`agent:${id}`} plain={true} onPress={watch}>
      <Text>{`▶ ${description}`}</Text>
    </Button>
  ))
