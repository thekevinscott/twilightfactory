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

// Escape cancels a confirmation, else leaves the issue view, as in tf's own. The key goes on unanswered after 50 ms, so
// neither is awaited.
export function backKeys(on: Parameters<Register>[0]) {
  on('ui.key', { component: 'Pane', requestId: PANE, key: 'escape' }, async ($, e, next) => {
    const last = await read($, opened)
    if (last.number === 0) { return next(e) }
    if (last.confirming) {
      void update($, opened, ({ confirming: _, ...rest }) => rest)
      return {}
    }
    void closeIssue($)
    return {}
  })
  // Left is back too. Passed on, Claude Code takes it to background the session.
  on('ui.key', { component: 'Pane', requestId: PANE, key: 'left' }, async ($, e, next) => {
    if ((await read($, opened)).number === 0) { return next(e) }
    void closeIssue($)
    return {}
  })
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
  return issueView(ui, shownIssue, agent, { startHere, enter, press: approvalPress(set, run, action => refusal($, session.cwd, action), number, detail) })
}
