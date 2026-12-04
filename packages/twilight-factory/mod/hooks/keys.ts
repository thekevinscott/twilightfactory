import { atom, read } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import { startAgent } from './agents'
import { startable } from './issue'
import { openIssue } from './issue-list'
import { PANE, TITLE, session } from './pane'
import type { Opened, Snapshot } from '../types'

const diff = atom({ plugin: 'tf', key: 'diff' } as const, [] as string[], { shape: 'diff-1' })
const opened = atom({ plugin: 'tf', key: 'opened' } as const, { number: 0 } as Opened, { shape: 'opened-1' })
const snapshot = atom({ plugin: 'tf', key: 'snapshot' } as const, { issues: [] } as Snapshot, { shape: 'snapshot-2' })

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
  if (!issue) { return false }
  // Taken even when no agent starts, or the a goes on to the prompt (#938).
  if (repo && session.cwd && startable(issues, issue.number, await $.agent.list())) {
    void startAgent($, session.cwd, repo, issue.number)
  } else if ((issue.pullRequests ?? []).length > 0) {
    $.ui.toast(`tf: no agent: a pull request closes #${issue.number}`)
  }
  return true
}

// Enter on the list's row `ringed` opens that issue. Taken here, not left to the row's onPress: a redraw that lands
// with the key, as the one after the ring moves can under load, drops the press (#758). Whether the key was taken.
export async function enterKey($: EngineInterface, ringed: string | undefined) {
  if (!(ringed && session.rows.includes(ringed))) { return false }
  if ((await read($, opened)).number !== 0 || (await read($, diff)).length > 0) { return false }
  void openIssue($, Number(ringed.slice(1)))
  return true
}

const MOVES: Record<string, (rows: string[], at: number) => string | undefined> = {
  j: (rows, at) => (at < 0 ? undefined : rows[at + 1]),
  k: (rows, at) => (at < 0 ? undefined : rows[at - 1]),
  g: rows => rows[0],
  G: rows => rows.at(-1),
}

// j and k move the list's ring down and up a row, g and G to its first and last. The row it moved to, if the key was taken.
// Not awaited: the ring is drawn before the focus call resolves, so a key sent on seeing it would read the old row.
export async function vimKey($: EngineInterface, ringed: string | undefined, { key, shift }: { key: string; shift?: true }) {
  if ((await read($, opened)).number !== 0 || (await read($, diff)).length > 0) { return }
  const target = MOVES[key === 'g' && shift ? 'G' : key]?.(session.rows, session.rows.indexOf(ringed ?? ''))
  if (target === undefined || target === ringed) { return }
  void $.ui.focus({ requestId: PANE, key: target }).catch(() => undefined)
  return target
}
