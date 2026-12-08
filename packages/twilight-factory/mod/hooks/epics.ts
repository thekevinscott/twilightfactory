import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import { PANE, resize } from './pane'
import type { Issue } from '../types'

const expanded = atom({ plugin: 'tf', key: 'expanded' } as const, [] as number[], { shape: 'expanded-1' })

// The epic on the row `ringed`, if it is a top-level row with sub-issues: sub-issues are never expanded in turn.
export const epicAt = (issues: Issue[], ringed: string | undefined) =>
  issues.find(issue => `#${issue.number}` === ringed && (issue.subIssues?.length ?? 0) > 0)?.number

export async function isExpanded($: EngineInterface, epic: number) {
  return (await read($, expanded)).includes(epic)
}

// e on an epic's row, or a click on the bar's e, opens or closes its sub-issues (#1030).
export async function toggleEpic($: EngineInterface, epic: number) {
  const ring = () => $.ui.focus({ requestId: PANE, key: `#${epic}` }).catch(() => undefined)
  await update($, expanded, all => (all.includes(epic) ? all.filter(n => n !== epic) : [...all, epic]))
  // Ringed with the rows' change, as a slow resize under load left the ring off the epic past a second; again after
  // it, as the pane's new height redraws it.
  await ring()
  await resize($)
  await ring()
}
