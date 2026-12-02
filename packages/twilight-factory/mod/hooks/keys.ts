import { atom, read } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import { startAgent } from './agents'
import { PANE, TITLE, session } from './pane'
import type { Opened, Snapshot } from '../types'

const diff = atom({ plugin: 'tf', key: 'diff' } as const, [] as string[], { shape: 'diff-1' })
const opened = atom({ plugin: 'tf', key: 'opened' } as const, { number: 0 } as Opened, { shape: 'opened-1' })
const snapshot = atom({ plugin: 'tf', key: 'snapshot' } as const, { issues: [] } as Snapshot, { shape: 'snapshot-1' })

// Up from an empty prompt takes the pane, as tf's own does; Escape hands the keys back.
export function upKey(on: Parameters<Register>[0]) {
  on('ui.key', { component: 'Prompt', key: 'up' }, async ($, e, next) => {
    const [{ text }, { issues }] = await Promise.all([$.prompt.read(), read($, snapshot)])
    const newest = issues.find(issue => issue.state !== 'closed')
    if (text !== '' || e.ctrl || e.shift || e.meta || !newest) { return next(e) }
    const { isPlaced } = await $.ui.open({ id: PANE, title: TITLE, focus: true })
    if (!isPlaced) { return next(e) }
    void $.ui.focus({ requestId: PANE, key: `#${newest.number}` })
    return {}
  })
}

// a on the list's row `ringed` starts an agent on that issue, as tf's own pane does. Whether the key was taken.
export async function agentKey($: EngineInterface, ringed: string | undefined) {
  if ((await read($, opened)).number !== 0 || (await read($, diff)).length > 0) { return false }
  const { repo, issues } = await read($, snapshot)
  const issue = [...issues, ...issues.flatMap(top => top.subIssues ?? [])].find(({ number }) => `#${number}` === ringed)
  if (!(issue && repo && session.cwd)) { return false }
  void startAgent($, session.cwd, repo, issue.number)
  return true
}
