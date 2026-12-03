import type { ElementTable, EngineInterface, UiPressArgument } from 'claude-code'

import { cliPath } from './format'
import { refusal } from './session'

const lastLine = ({ exitCode, stderr }: { exitCode: number; stderr: string }) => stderr.trim().split('\n').at(-1) || `exit ${exitCode}`

// The status row's menu, as tf's own (run-menu.ts): a run of either kind on main, then auto mode.
export const MENU = ['plain', 'measured', 'auto'] as const

export const MENU_ROWS = MENU.length

const menuLabel = (key: string, auto: boolean) => (key === 'auto' ? `auto agents: ${auto ? 'on' : 'off'}` : `${key} run`)

export const menuItems = ({ Button, Text }: ElementTable, auto: boolean, choose: (e: UiPressArgument) => unknown) =>
  MENU.map(key => (
    <Button key={key} plain={true} onPress={choose}>
      <Text>{`  ${menuLabel(key, auto)}`}</Text>
    </Button>
  ))

// Whether tf did it.
export async function runChoice($: EngineInterface, cwd: string | undefined, key: string, auto: boolean) {
  const turn = auto ? 'off' : 'on'
  const [args, done, undone] =
    key === 'auto' ? [['auto', turn], `auto agents ${turn}`, `turn auto agents ${turn}`] : [['dispatch', key], `started a ${key} run on main`, `start a ${key} run`]
  const refused = await refusal($, cwd, args[0] ?? '')
  if (refused) {
    $.ui.toast(`tf: couldn't ${undone}: ${refused}`)
    return false
  }
  const result = await $.process.run(['node', cliPath($.plugin.root), ...args], { cwd })
  $.ui.toast(result.exitCode === 0 ? `tf: ${done}` : `tf: couldn't ${undone}: ${lastLine(result)}`)
  return result.exitCode === 0
}
