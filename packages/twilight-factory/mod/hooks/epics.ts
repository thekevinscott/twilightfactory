import { read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import { PANE, diff, expanded, opened, resize, snapshot } from './pane'

// Right or left on the list's row `ringed`: on an epic they open and close its sub-issues, on a sub-issue left goes
// up to its epic. Whether the key was taken. A declaration, so the hooks module follows $ into it.
export async function branch($: EngineInterface, ringed: string | undefined, open: boolean) {
  if ((await read($, opened)).number !== 0 || (await read($, diff)).length > 0) { return false }
  const { issues } = await read($, snapshot)
  const shown = await read($, expanded)
  const epic = issues.find(issue => `#${issue.number}` === ringed && issue.subIssues?.length)
  if (epic) {
    await update($, expanded, all => (open ? [...new Set([...all, epic.number])] : all.filter(n => n !== epic.number)))
    await resize($)
    return true
  }
  const parent = issues.find(issue => shown.includes(issue.number) && issue.subIssues?.some(sub => `#${sub.number}` === ringed))
  if (parent && !open) {
    await $.ui.focus({ requestId: PANE, key: `#${parent.number}` })
    return true
  }
  return false
}
