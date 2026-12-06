import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import { agentEnded, agentRequest, dropGone, stopIdle } from './agent-requests'
import { commandBar, ringedCommands } from './command-bar'
import { diffView } from './diff'
import { FADE_MS, HOLD_MS, envMs } from './fade'
import { runJson } from './failure'
import { failureRowCount, failureRows } from './failure-rows'
import { cliPath, wanted } from './format'
import { closedIcons, issueRows, rereadCrashedIssue, resumeFading, rowKeys, trackClosed } from './issue-list'
import { backKeys, openedIssue } from './issue-view'
import { agentKey, arrowKey, closeKey, enterKey, expandKey, upKey, vimKey } from './keys'
import { findHome } from './home'
import { originRepo, startLoop } from './loop'
import { followNotices } from './notices'
import { PANE, TITLE, refreshAgents, resize, session } from './pane'
import type { Render$, Ui } from './pane'
import { MENU, MENU_ROWS } from './menu'
import { about } from './prompts'
import { closeReview, markReviewed, turnPage } from './review'
import { isSpare } from './session'
import type { Arrow } from './table'
import { isSettingInput, settingsKeys, settingsMove, settingsPopover } from './settings'
import { menuEscape, statusKeys, statusMenu, statusRow } from './status-row'
import type { Fading, Opened, Running, Snapshot } from '../types'

const agents = atom({ plugin: 'tf', key: 'agents' } as const, [] as Running[], { shape: 'agents-2' })
const diff = atom({ plugin: 'tf', key: 'diff' } as const, [] as string[], { shape: 'diff-1' })
const diffPage = atom({ plugin: 'tf', key: 'diffPage' } as const, 0, { shape: 'diff-page-1' })
const expanded = atom({ plugin: 'tf', key: 'expanded' } as const, [] as number[], { shape: 'expanded-1' })
const fading = atom({ plugin: 'tf', key: 'fading' } as const, { now: 0, issues: [] } as Fading, { shape: 'fading-1' })
const opened = atom({ plugin: 'tf', key: 'opened' } as const, { number: 0 } as Opened, { shape: 'opened-1' })
const snapshot = atom({ plugin: 'tf', key: 'snapshot' } as const, { issues: [] } as Snapshot, { shape: 'snapshot-2' })

// A read that failed to list the issues closed none of them.
const readIssues = (value: Snapshot | undefined) => (value && !(value.error || value.issuesError) ? value.issues : undefined)

// The mod draws what `tf state --json` reads; Kevin's approvals of drafts go through `tf approve`. tf's loop is `tf run`, which the mod starts when none runs.
// The agents run here, as subagents of this session: tf's process starts none.
// The status row's menu starts a tests run on main, as tf's own does.
// tf's issue and pull request machines start and stop their agents here, as tf-worker subagents (#805).

const REFRESH_MS = 60_000
const AGENTS_MS = 2000
const REFOCUS_MS = 50

// The popover takes no room in the column, so a short list still grows to hold it. The bar keeps to the pane's last row
// (#1013): docked, the column fills the pane, as flexGrow alone leaves it the list's height.
function columnHeight(placement: string, bodyRows: number, popoverRows: number | undefined) {
  const tall = Math.max(placement === 'dock' ? bodyRows : 0, popoverRows === undefined ? 0 : 1 + popoverRows)
  return tall > 0 ? tall : undefined
}

// The review or an opened issue take the pane over until back, as tf's own take its window: a pane opened
// from a press here would open behind this one.
// Where an arrow moves the ring: within the settings popover while it is open, else on the status row or the list.
// Declared here, not in register, as Claude Code follows $ only into a function declared at the top of the file.
function arrow($: Parameters<typeof arrowKey>[0], modal: string[], drawn: string[], table: string[][], key: Arrow) {
  if (modal.length === 0) { return arrowKey($, drawn, table, session.ringed, key) }
  const target = settingsMove(modal, session.ringed, key)
  if (target && target !== session.ringed) {
    session.ringed = target
    // The popover draws its ringed setting's name reversed, and a focus raised off a key draws nothing anew.
    void $.ui
      .focus({ requestId: PANE, key: target })
      .then(() => $.ui.invalidate('ui.render'))
      .catch(() => undefined)
  }
  return target
}

async function takeover($: Render$, ui: Ui, shown: Snapshot, columns: number) {
  const shownDiff = await read($, diff)
  if (shownDiff.length > 0) {
    return diffView(ui, shownDiff, await read($, diffPage), () => closeReview($), page => void turnPage($, shownDiff, page), () => void markReviewed($))
  }
  const shownIssue = await read($, opened)
  return shownIssue.number === 0 ? undefined : openedIssue($, ui, shown, shownIssue, columns)
}

// The status menu or the settings, drawn last over the list, with their keys in order and the rows they cover.
async function popovers($: Render$, ui: Ui, columns: number) {
  const menu = await statusMenu($, ui)
  if (menu) { return { element: menu, keys: [...MENU], rows: MENU_ROWS, modal: [] as string[] } }
  const shown = await settingsPopover($, ui, columns)
  return shown && { ...shown, modal: shown.keys }
}

export const register: Register = on => {
  // One refresh at a time: a slow one must not overlap the next tick, or it starts a second agent in a worktree.
  // A change during a refresh folds into one more after it, since that refresh may have read GitHub before it.
  let refreshing = false
  let again: 'tick' | 'github' | undefined
  // One journal follower per session, started once the repository is known.
  let journaling = false
  // Set once session.start has run; /clear binds a new session with the atoms reset and raises no session.start (#927).
  let reread: (() => Promise<void>) | undefined

  upKey(on)
  backKeys(on)
  menuEscape(on)
  settingsKeys(on)

  on('session.start', async ($, e, next) => {
    if (await isSpare($).catch(() => false)) { return next(e) }
    const home = await findHome($, e.cwd)
    session.cwd = home
    const cli = cliPath($.plugin.root)
    const journal = (repo: string) => {
      if (journaling) { return }
      journaling = true
      const onOutput = async (noticeDetail: string | undefined) => {
        try {
          await update($, snapshot, last => ({ ...last, noticeDetail }))
          await resize($)
        } catch {
          // The next notice or read draws it.
        }
      }
      void followNotices($, repo, {
        onChange: () => void refresh('github'),
        onLine: line => void agentRequest($, home, line),
        onOutput: output => void onOutput(output),
      }).catch(() => undefined)
    }
    session.hold = envMs(await $.env.get('TF_FADE_HOLD_MS'), HOLD_MS)
    session.duration = Number(await $.env.get('TF_FADE_MS')) || FADE_MS
    const pinned = envMs(await $.env.get('TF_SPIN_FRAME'), -1)
    session.spinFrame = pinned < 0 ? undefined : pinned
    const loop = async () => {
      const repo = await originRepo($, home).catch(() => undefined)
      if (!repo) { return }
      const { readOnly } = await startLoop($, cli, home, repo)
      if (readOnly !== undefined) { await update($, snapshot, last => ({ ...last, readOnly })) }
    }
    const timeoutMs = envMs(await $.env.get('TF_STATE_TIMEOUT_MS'), 0)
    const readGithub = async () => {
      const { value, failure, detail } = await runJson<Snapshot>($, ['node', cli, 'state', '--json'], timeoutMs ? { timeoutMs } : undefined)
      const { issues: previous } = await read($, snapshot)
      const listed = readIssues(value)
      const icons = listed && (await closedIcons($, previous, listed))
      // A failed read keeps the issues last shown.
      await update($, snapshot, last => (value ? { ...value, readOnly: last.readOnly, noticeDetail: last.noticeDetail } : { ...last, failure, failureDetail: detail }))
      if (listed && icons) { await trackClosed($, previous, listed, icons) }
      await resize($)
      if (value?.repo) { journal(value.repo) }
    }
    // A tick reads GitHub only to retry a read that failed; GitHub's changes come from tf's loop (#749).
    const refreshOnce = async (github: boolean) => {
      await loop().catch(() => undefined)
      const { failure, error } = await read($, snapshot)
      if (github || failure || error) { await readGithub() }
      const after = await read($, snapshot)
      if (!(after.failure || after.error)) { await rereadCrashedIssue($).catch(() => undefined) }
    }
    const refresh = async (reason: 'tick' | 'github') => {
      again = again === 'github' ? again : reason
      if (refreshing) { return }
      refreshing = true
      try {
        while (again) {
          const github = again === 'github'
          again = undefined
          await refreshOnce(github)
        }
      } finally {
        refreshing = false
      }
    }
    await $.command.register({ name: 'twilightfactory', description: 'Show twilight factory: the state of main and the issues' })
    void $.ui.open({ id: PANE, title: TITLE })
    reread = () => refresh('github')
    void refresh('github')
    // GitHub's changes come from tf's loop (followNotices). The clock stands for the inputs no event reaches: the agents'
    // worktrees, git, and a loop that isn't running.
    $.clock.every(envMs(await $.env.get('TF_REFRESH_MS'), REFRESH_MS) || REFRESH_MS, () => void refresh('tick'))
    $.clock.every(AGENTS_MS, () => void refreshAgents($).catch(() => undefined))
    $.clock.every(AGENTS_MS, () => void stopIdle($).catch(() => undefined))
    $.clock.every(AGENTS_MS, () => void dropGone($, home).catch(() => undefined))
    await resumeFading($)
    return next(e)
  })

  on('session.load', async (_$, e, next) => {
    const loaded = await next(e)
    if (loaded.id) { void reread?.() }
    return loaded
  })

  on('prompt.compose', async ($, e, next) => {
    const { sections } = await next(e)
    const { repo } = await read($, snapshot)
    return { sections: [...sections, { id: 'tf:about', text: about(repo), scope: 'session' as const }] }
  })

  on('command.run', { command: 'twilightfactory' }, async $ => {
    session.paneRows = wanted(await read($, snapshot), await read($, opened))
    await $.ui.open({ id: PANE, title: TITLE, rows: session.paneRows })
    return { text: 'tf pane opened' }
  })

  // The issue rows and the issue view's agent row follow agents as they start and stop.
  on('agent.spawn', async ($, e, next) => {
    const started = await next(e)
    void refreshAgents($).catch(() => undefined)
    $.ui.invalidate('ui.render')
    return started
  })

  // tf's machines read a tf-worker's end from its state file (#805).
  on('turn.complete', async ($, e, next) => {
    const ended = await next(e)
    if (e.agentId) { await agentEnded($, e.agentId, e.reason === 'answer').catch(() => undefined) }
    return ended
  })

  on('agent.report', async ($, e, next) => {
    const reported = await next(e)
    $.ui.invalidate('ui.render')
    return reported
  })

  // When what the pane draws changes, Claude Code keeps the ring at its index and raises no ui.focus (#693). A row
  // still drawn gets the ring back a beat later, as the render runs before the frame is drawn (#718); one gone is
  // followed to its index.
  let drawn: string[] = []
  // The list's focusable cells, by row, as last drawn.
  let table: string[][] = []
  // The settings popover's keys, as last drawn; empty while it is closed.
  let modal: string[] = []
  // The row to put the ring back on, if any.
  const follow = (keys: string[]) => {
    const at = session.ringed === undefined ? -1 : drawn.indexOf(session.ringed)
    drawn = keys
    if (at < 0 || keys.length === 0 || session.ringed === undefined) { return }
    const now = keys.indexOf(session.ringed)
    if (now < 0) { session.ringed = keys[Math.min(at, keys.length - 1)] }
    return now >= 0 && now !== at ? session.ringed : undefined
  }
  // The command bar follows the ring.
  on('ui.focus', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    session.ringed = e.element
    const focused = await next(e)
    $.ui.invalidate('ui.render')
    return focused
  })
  // The ring's own ui.focus can land after the next key under load, so a move records where it put the ring.
  const moved = (row: string | false | undefined) => {
    if (row) { session.ringed = row }
    return Boolean(row)
  }
  // The pane never passes left or right on: Claude Code takes left to background the session, and the pane goes with it (#947).
  // In a settings input they move its cursor.
  on('ui.key', { component: 'Pane', requestId: PANE, key: 'right' }, async ($, e, next) => {
    if (modal.length > 0 && isSettingInput(session.ringed)) { return next(e) }
    moved(arrow($, modal, drawn, table, 'right'))
    return {}
  })
  on('ui.key', { component: 'Pane', requestId: PANE, key: 'left' }, async ($, e, next) => {
    if (modal.length > 0 && isSettingInput(session.ringed)) { return next(e) }
    moved(arrow($, modal, drawn, table, 'left'))
    return {}
  })
  on('ui.key', { component: 'Pane', requestId: PANE, key: 'up' }, async ($, e, next) => (!(e.ctrl || e.meta || e.shift) && (moved(arrow($, modal, drawn, table, 'up')) || modal.length > 0) ? {} : next(e)))
  on('ui.key', { component: 'Pane', requestId: PANE, key: 'down' }, async ($, e, next) => (!(e.ctrl || e.meta || e.shift) && (moved(arrow($, modal, drawn, table, 'down')) || modal.length > 0) ? {} : next(e)))
  on('ui.key', { component: 'Pane', requestId: PANE, key: 'return' }, async ($, e, next) => (!(e.ctrl || e.meta || e.shift) && (await enterKey($, session.ringed)) ? {} : next(e)))
  on('ui.key', { component: 'Pane', requestId: PANE, key: 'a' }, async ($, e, next) => (!(e.ctrl || e.meta) && (await agentKey($, session.ringed)) ? {} : next(e)))
  on('ui.key', { component: 'Pane', requestId: PANE, key: 'x' }, async ($, e, next) => (!(e.ctrl || e.meta) && (await closeKey($, session.ringed)) ? {} : next(e)))
  on('ui.key', { component: 'Pane', requestId: PANE, key: 'e' }, async ($, e, next) => (!(e.ctrl || e.meta) && (await expandKey($, session.ringed)) ? {} : next(e)))
  on('ui.key', { component: 'Pane', requestId: PANE, key: 'j' }, async ($, e, next) => (moved(!(e.ctrl || e.meta) && (await vimKey($, session.ringed, e))) ? {} : next(e)))
  on('ui.key', { component: 'Pane', requestId: PANE, key: 'k' }, async ($, e, next) => (moved(!(e.ctrl || e.meta) && (await vimKey($, session.ringed, e))) ? {} : next(e)))
  on('ui.key', { component: 'Pane', requestId: PANE, key: 'g' }, async ($, e, next) => (moved(!(e.ctrl || e.meta) && (await vimKey($, session.ringed, e))) ? {} : next(e)))
  on('ui.key', { component: 'Pane', requestId: PANE, key: 'G' }, async ($, e, next) => (moved(!(e.ctrl || e.meta) && (await vimKey($, session.ringed, e))) ? {} : next(e)))

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const ui = $.ui.resolve(e)
    const shown = await read($, snapshot)
    const over = await takeover($, ui, shown, e.props.bodyColumns)
    if (over) {
      drawn = []
      table = []
      modal = []
      return over
    }
    const popover = await popovers($, ui, e.props.bodyColumns)
    modal = popover?.modal ?? []
    const commands = await ringedCommands($, shown, e.props.isFocused ? session.ringed : undefined)
    const room = Math.max(1, (e.viewport?.rows ?? 24) - 4 - failureRowCount(shown) - (session.bar ? 1 : 0))
    const [live, faded, open] = [await read($, agents), await read($, fading), await read($, expanded)]
    table = rowKeys(shown, faded, open, room)
    const back = follow([...statusKeys(shown), ...table.flat(), ...(popover?.keys ?? [])])
    if (back) { $.clock.after(REFOCUS_MS, () => void $.ui.focus({ requestId: PANE, key: back }).catch(() => undefined)) }
    const { Box } = ui
    return (
      <Box flexDirection="column" flexGrow={1} minHeight={columnHeight(e.props.placement, e.props.scroll.bodyRows, popover?.rows)}>
        {statusRow($, ui, shown, e.props.bodyColumns)}
        {issueRows($, ui, shown, faded, open, room, live, e.props.bodyColumns)}
        {failureRows(ui, shown)}
        <Box flexGrow={1} />
        {commandBar($, ui, commands)}
        {popover?.element}
      </Box>
    )
  })
}
