import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import { startAgent } from './agents'
import { approvalPress } from './approval'
import { denied, FAILED, runOk } from './failure'
import { cliPath } from './format'
import { issueView, owns } from './issue'
import { PANE, resize, session } from './pane'
import type { Render$, Ui } from './pane'
import { refusal } from './session'
import type { Opened, Snapshot } from '../types'

const opened = atom({ plugin: 'tf', key: 'opened' } as const, { number: 0 } as Opened, { shape: 'opened-1' })

async function closeIssue($: EngineInterface) {
  await update($, opened, () => ({ number: 0 }))
  await resize($)
}

// Escape, or a click on its hint, cancels a confirmation, else leaves the issue view, as in tf's own.
async function back($: EngineInterface) {
  if ((await read($, opened)).confirming) {
    await update($, opened, ({ confirming: _, ...rest }) => rest)
    return
  }
  await closeIssue($)
}

// The key goes on unanswered after 50 ms, so back is not awaited.
export function backKeys(on: Parameters<Register>[0]) {
  on('ui.key', { component: 'Pane', requestId: PANE, key: 'escape' }, async ($, e, next) => {
    if ((await read($, opened)).number === 0) { return next(e) }
    void back($)
    return {}
  })
  // Left is back too. Passed on, Claude Code takes it to background the session.
  on('ui.key', { component: 'Pane', requestId: PANE, key: 'left' }, async ($, e, next) => {
    if ((await read($, opened)).number === 0) { return next(e) }
    void closeIssue($)
    return {}
  })
}

// Down from the top row goes to the agent's row under it. Claude Code's own Down takes the ring to the next Button
// drawn, which is the Esc back hint beside start agent (#885). Opening the issue puts the ring on start agent but
// raises no ui.focus, so `ringed` may still name the list's row. The row it moved to, if the key was taken.
export async function downKey($: EngineInterface, ringed: string | undefined) {
  const { number } = await read($, opened)
  const onTop = ringed === 'start-agent' || ringed === 'back' || session.rows.includes(ringed ?? '')
  if (number === 0 || !onTop) { return }
  if (!(await $.agent.list()).some(owns(number))) { return }
  void $.ui.focus({ requestId: PANE, key: 'agent' }).catch(() => undefined)
  return 'agent'
}

// One issue, drilled into from the list, until Escape or Left.
export async function openedIssue($: Render$, ui: Ui, shown: Snapshot, shownIssue: Opened) {
  const { number, issue: detail } = shownIssue
  const set = (change: (last: Opened) => Opened) => update($, opened, change)
  const run = (argv: string[]) => runOk($, ['node', cliPath($.plugin.root), ...argv])
  const agent = (await $.agent.list()).find(owns(number))
  // Enter goes into the agent's session, as in tf's own issue view.
  const enter = async () => {
    if (!agent) { return }
    const { deny } = await $.ui.view({ agentId: agent.id })
    if (deny) { $.ui.toast(`tf: couldn't open the agent: ${FAILED[denied($, agent.id, deny)]}`) }
  }
  const startHere = () => {
    if (session.cwd && shown.repo) { void startAgent($, session.cwd, shown.repo, number) }
  }
  return issueView(ui, shownIssue, agent, { startHere, back: () => back($), enter, press: approvalPress(set, run, action => refusal($, session.cwd, action), number, detail) })
}
