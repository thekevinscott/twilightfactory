import type { ElementTable, EngineInterface, UiPressArgument } from 'claude-code'

import type { Running } from '../types'

const LIVE = new Set(['pending', 'running', 'waiting'])

// The status row's gap between its elements.
export const GAP = 2

const MORE = '…'

// Agents run inside Claude Code, so the status row shows this session's subagents that have not ended, as tf's shows its fixer.
export async function liveAgents($: EngineInterface): Promise<Running[]> {
  return (await $.agent.list()).filter(agent => agent.kind === 'local_agent' && LIVE.has(agent.status)).map(({ id, description }) => ({ id, description }))
}

// Cells a text takes on the terminal: an emoji drawn as one takes two.
export const cells = (text: string) => [...text].reduce((sum, char) => sum + (/\p{Emoji_Presentation}/u.test(char) ? 2 : 1), 0)

const short = ({ description }: Running) => description.match(/#\d+/)?.[0] ?? description

const width = (texts: string[]) => texts.reduce((sum, text) => sum + GAP + cells(text), 0)

// Each agent in full while all fit in room; else their count, then the issue numbers that fit whole and … for the rest.
export const runningButtons = ({ Button, Text }: ElementTable, live: Running[], room: number, watch: (press: UiPressArgument) => void) => {
  const button = ({ id }: Running, text: string) => (
    <Button key={`agent:${id}`} plain={true} onPress={watch}>
      <Text>{text}</Text>
    </Button>
  )
  const full = live.map(agent => `▶ ${agent.description}`)
  if (width(full) <= room) { return live.map((agent, at) => button(agent, full[at] as string)) }
  const head = `▶ ${live.length} agent${live.length === 1 ? '' : 's'}:`
  const labels = live.map(short)
  let shown = labels.length
  while (shown > 0 && width([head, ...labels.slice(0, shown), ...(shown < labels.length ? [MORE] : [])]) > room) { shown -= 1 }
  return [
    <Text key="agents">{head}</Text>,
    ...live.slice(0, shown).map((agent, at) => button(agent, labels[at] as string)),
    ...(shown < live.length ? [<Text key="more">{MORE}</Text>] : []),
  ]
}
