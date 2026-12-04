import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import { PANE, resize } from './pane'
import type { Opened, Snapshot } from '../types'

const diff = atom({ plugin: 'tf', key: 'diff' } as const, [] as string[], { shape: 'diff-1' })
const expanded = atom({ plugin: 'tf', key: 'expanded' } as const, [] as number[], { shape: 'expanded-1' })
const opened = atom({ plugin: 'tf', key: 'opened' } as const, { number: 0 } as Opened, { shape: 'opened-1' })
const snapshot = atom({ plugin: 'tf', key: 'snapshot' } as const, { issues: [] } as Snapshot, { shape: 'snapshot-2' })

// Right or left on the list's row `ringed`: on an epic they open and close its sub-issues, on a sub-issue left goes
// up to its epic. The list takes both on every row: passed on, Claude Code takes left to background the session (#928).
// Whether the key was taken. A declaration, so the hooks module follows $ into it.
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
  }
  return true
}
