import { startable } from './issue'
import { resize, session } from './pane'
import type { Render$, Ui } from './pane'
import type { Snapshot } from '../types'

// What the ringed issue row offers its keys.
interface BarRow {
  startable: boolean
}

interface Command {
  key: string
  label: string
  shows: (row: BarRow) => boolean
}

// The keys taken in keys.ts, one line each.
const COMMANDS: Command[] = [{ key: 'a', label: 'start an agent', shows: row => row.startable }]

// Drawn before the pane has grown its row, the bar overflows the pane, which scrolls and drops the next arrow (#985).
let grown = false

async function grow($: Render$) {
  await resize($)
  if (session.bar && !grown) {
    grown = true
    $.ui.invalidate('ui.render')
  }
}

// The commands for the issue row `ringed`, if it is one. The pane grows a row while the bar shows.
export async function ringedCommands($: Render$, shown: Snapshot, ringed: string | undefined) {
  const row = ringed?.startsWith('#') ? { startable: startable(shown.issues, Number(ringed.slice(1)), await $.agent.list()) } : undefined
  const commands = row ? COMMANDS.filter(({ shows }) => shows(row)) : []
  if (commands.length > 0 !== session.bar) {
    session.bar = commands.length > 0
    grown = false
    $.clock.after(0, () => void grow($).catch(() => undefined))
  }
  return grown ? commands : []
}

// The pane's bottom row while an issue row holds the ring (#978).
export function commandBar({ Box, Text }: Ui, commands: Command[]) {
  if (commands.length === 0) { return null }
  return (
    <Box flexDirection="row" height={1} overflow="hidden">
      {commands.map(({ key, label }, index) => (
        <Box key={key} flexDirection="row">
          {index > 0 ? <Text>{'  '}</Text> : null}
          <Text bold={true}>{key}</Text>
          <Text dimColor={true}>{` ${label}`}</Text>
        </Box>
      ))}
    </Box>
  )
}
