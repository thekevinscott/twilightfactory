import { atom, read, update } from 'claude-code'
import type { EngineInterface, Hook } from 'claude-code'

import { FADE_MS, HOLD_MS } from './fade'
import { wanted } from './format'
import { owns } from './issue'
import { MENU_ROWS } from './menu'
import { liveAgents } from './running'
import type { Fading, Issue, Opened, RunMenu, Running, Snapshot } from '../types'

// The pane's state, shared by the features that draw into it.

export const PANE = 'tf'
export const TITLE = 'twilight factory'

export type Render$ = Parameters<Hook<'ui.render'>>[0]
export type Ui = ReturnType<Render$['ui']['resolve']>

export const snapshot = atom({ plugin: 'tf', key: 'snapshot' } as const, { issues: [] } as Snapshot, { shape: 'snapshot-2' })

export const opened = atom({ plugin: 'tf', key: 'opened' } as const, { number: 0 } as Opened, { shape: 'opened-1' })

export const diff = atom({ plugin: 'tf', key: 'diff' } as const, [] as string[], { shape: 'diff-1' })

export const fading = atom({ plugin: 'tf', key: 'fading' } as const, { now: 0, issues: [] } as Fading, { shape: 'fading-1' })

export const menu = atom({ plugin: 'tf', key: 'menu' } as const, { open: false } as RunMenu, { shape: 'menu-1' })

export const agents = atom({ plugin: 'tf', key: 'agents' } as const, [] as Running[], { shape: 'agents-1' })

// The epics whose sub-issues the list shows, by number.
export const expanded = atom({ plugin: 'tf', key: 'expanded' } as const, [] as number[], { shape: 'expanded-1' })

// Each issue, followed by the sub-issues of an expanded epic, each carrying the number of the epic it sits under.
export const treeRows = (issues: Issue[], open: number[]) =>
  issues.flatMap(issue => [
    { issue, epic: undefined as number | undefined },
    ...(open.includes(issue.number) ? (issue.subIssues ?? []).map(sub => ({ issue: sub, epic: issue.number as number | undefined })) : []),
  ])

export const session = {
  // The checkout the session runs in, where the menu's commands run.
  cwd: undefined as string | undefined,
  // Re-opening an open pane sets its rows anew; a pane the person closed stays closed.
  paneRows: 0,
  // The pane's fade timings, read once a session starts.
  hold: HOLD_MS,
  duration: FADE_MS,
  // The list's rows as last drawn, top to bottom, by key: j, k, g and G walk them.
  rows: [] as string[],
}

export async function refreshAgents($: EngineInterface) {
  const live = await liveAgents($)
  if (JSON.stringify(live) !== JSON.stringify(await read($, agents))) { await update($, agents, () => live) }
}

// Rows the list or the issue view draws beyond what wanted counts: the open menu, expanded sub-issues, the issue's agent.
async function extraRows($: EngineInterface, number: number) {
  if (number === 0) {
    const { issues } = await read($, snapshot)
    const subs = treeRows(issues, await read($, expanded)).length - issues.length
    return ((await read($, menu)).open ? MENU_ROWS : 0) + subs
  }
  return (await $.agent.list()).some(owns(number)) ? 1 : 0
}

export async function resize($: EngineInterface, review?: string[]) {
  const shownDiff = review ?? (await read($, diff))
  const shownIssue = await read($, opened)
  // The review takes the pane over: its back row, then the diff.
  const next = shownDiff.length > 0 ? 1 + shownDiff.length : wanted(await read($, snapshot), shownIssue) + (await extraRows($, shownIssue.number))
  if (next === session.paneRows || (await $.ui.panes()).every(pane => pane.id !== PANE)) { return }
  session.paneRows = next
  await $.ui.open({ id: PANE, title: TITLE, rows: session.paneRows })
}
