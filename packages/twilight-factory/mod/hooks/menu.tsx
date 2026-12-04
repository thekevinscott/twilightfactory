import type { ElementTable, EngineInterface, UiPressArgument } from 'claude-code'

import { FAILED, runOk } from './failure'
import { cliPath } from './format'
import { refusal } from './session'

// The status row's menu: a plain run on main. Measured runs stay off it (#957).
export const MENU = ['plain'] as const

export const MENU_ROWS = MENU.length

export const menuItems = ({ Button, Text }: ElementTable, choose: (e: UiPressArgument) => unknown) =>
  MENU.map(key => (
    <Button key={key} plain={true} onPress={choose}>
      <Text>{`  ${key} run`}</Text>
    </Button>
  ))

// Whether tf did it.
export async function runChoice($: EngineInterface, cwd: string | undefined, key: string) {
  const args = ['dispatch', key]
  const [done, undone] = [`started a ${key} run on main`, `start a ${key} run`]
  const refused = await refusal($, cwd, 'dispatch')
  if (refused) {
    $.ui.toast(`tf: couldn't ${undone}: ${FAILED[refused]}`)
    return false
  }
  const failure = await runOk($, ['node', cliPath($.plugin.root), ...args], { cwd })
  $.ui.toast(failure ? `tf: couldn't ${undone}: ${FAILED[failure]}` : `tf: ${done}`)
  return !failure
}
