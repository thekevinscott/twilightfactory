import type { EngineInterface } from 'claude-code'

import { cliPath } from './format'
import type { Release } from '../types'
import { refusal } from './session'

// Kevin confirms a release in a dialog; tf cuts it at the last green commit.
export async function cut($: EngineInterface, { due, sha, tag, since }: Release) {
  if (!(due && sha)) {
    $.ui.toast('tf: no release due')
    return
  }
  const answer = await $.ui.ask(`${since}, up to the last green commit. Release ${sha.slice(0, 7)} as ${tag}?`, ['Release', 'Cancel']).catch(() => 'Cancel')
  if (answer !== 'Release') { return }
  const refused = await refusal($, undefined, 'release')
  if (refused) {
    $.ui.toast(`tf: no release: ${refused}`)
    return
  }
  const { exitCode, stdout, stderr } = await $.process.run(['node', cliPath($.plugin.root), 'release', sha])
  $.ui.toast(exitCode === 0 ? `tf: ${stdout.trim()}` : stderr.trim() || `tf: release exited ${exitCode}`)
}
