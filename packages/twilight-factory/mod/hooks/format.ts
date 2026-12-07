import { FAILED } from './failure'
import { failureRowCount } from './failure-rows'
import type { Issue, IssueDetail, Main, Opened, RunProgress, Snapshot } from '../types'

// The text the pane shows for tf's state.

export const BACK = '← back'

// Cells a text takes on the terminal: an emoji drawn as one takes two.
export const cells = (text: string) => [...text].reduce((sum, char) => sum + (/\p{Emoji_Presentation}/u.test(char) ? 2 : 1), 0)

// Only a file's own +++ and --- headers go uncoloured: a wrapped row of `i++` reads +++ too.
export const diffColor = (line: string) => {
  if (/^\+(?!\+\+ (?:b\/|\/dev\/null))/.test(line)) { return 'diffAdded' }
  return /^-(?!-- (?:a\/|\/dev\/null))/.test(line) ? 'diffRemoved' : undefined
}

// Cuts a text into pieces, the first up to `first` cells wide and the rest up to `rest`.
const cut = (text: string, first: number, rest: number) => {
  const pieces = ['']
  let width = 0
  for (const char of text) {
    const size = cells(char)
    if (width + size > (pieces.length === 1 ? first : rest)) {
      pieces.push('')
      width = 0
    }
    pieces[pieces.length - 1] += char
    width += size
  }
  return pieces
}

// The text cut to at most `width` cells.
export const clip = (text: string, width: number) => cut(text, Math.max(0, width), Math.max(1, width))[0] ?? ''

// A diff line wider than the pane, as rows that each repeat its gutter, so paging counts rows and colour holds (#883).
export const wrapDiff = (diff: string[], columns: number) =>
  diff.flatMap(line => {
    if (cells(line) <= columns) { return [line] }
    const gutter = diffColor(line) || line.startsWith(' ') ? line.slice(0, 1) : ''
    const [head = '', ...tail] = cut(line, columns, Math.max(1, columns - gutter.length))
    return [head, ...tail.map(piece => gutter + piece)]
  })

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`

// Elapsed against the last green run's duration; job counts sit still and then jump, as the shards finish together (#1023).
const runProgress = ({ started, typical }: Main) => {
  const elapsed = (Date.now() - Date.parse(started ?? '')) / 1000
  if (!(elapsed >= 0)) { return '' }
  return typical && elapsed < typical ? ` · ${clock(elapsed)} / ~${clock(typical)}` : ` · ${clock(elapsed)}`
}

const TONES = { green: '🟢', blue: '🔵', orange: '🟠', red: '🔴' }

// A loop running code older than the mod's sends no label (#658).
const label = (main: Main) => {
  if (main.label !== undefined) { return [main.tone ? TONES[main.tone] : '', `${main.label}${main.running ? runProgress(main) : ''}`].filter(Boolean).join(' ') }
  const { state, running, fixing = [], phase } = main
  if (state === 'STOP' && running) { return `🟢 tests running (${running})${runProgress(main)}` }
  if (state === 'STOP' && fixing.length > 0 && phase === 'question') { return `🔴 stuck · fixer gave up on #${fixing.join(' #')} · waiting on Kevin` }
  if (state === 'STOP' && fixing.length > 0) { return `🟠 fixing #${fixing.join(' #')}` }
  if (state === 'STOP') { return '🟢' }
  if (state === 'GO') { return '🔵 tests due' }
  if (state === 'FILE_ISSUE') { return '🟠 fixing' }
  return state
}

// tf's loop builds a snapshot each read, in seconds, and answers with its last one while a build is slow (#1231).
// One older than this means the loop is stuck (#1238).
export const STALE_MS = 3 * 60_000

const age = (ms: number) => (ms < 3_600_000 ? `${Math.floor(ms / 60_000)}m` : `${Math.floor(ms / 3_600_000)}h`)

// NaN for a snapshot with no build time.
export const snapshotAge = ({ builtAt }: Snapshot) => Date.now() - Date.parse(builtAt ?? '')

// A loop that exited on new code is back in seconds; past this its reads fail as any other (#1278).
export const RESTART_MS = 60_000

export const restarting = ({ restarting: since }: Snapshot) => since !== undefined && Date.now() - since < RESTART_MS

// A loop running code older than the mod's sends no warnings, so the mod works them out as it did (#658).
const ownWarnings = (snapshot: Snapshot) => {
  const { warning, behind } = snapshot
  const stale = snapshotAge(snapshot)
  const old = stale >= STALE_MS ? [`stale: ${age(stale)} old`] : []
  const lag = behind ? [`main is ${behind} commit${behind === 1 ? '' : 's'} behind origin/main`] : []
  return [...old, ...lag, ...(warning ? [warning] : [])]
}

// The loop's warnings, read-only and stale included, come from tf's API (#1281). Restarting and a failed read are the
// mod's own: they show while the API doesn't answer.
export const status = (snapshot: Snapshot) => {
  const { main, error, failure } = snapshot
  const loop = restarting(snapshot) ? ['tf restarting: its code changed'] : []
  const state = (failure && `tf ${FAILED[failure]}`) ?? error ?? [main ? label(main) : '⚪ checking', ...loop].join(' · ')
  const notes = snapshot.warnings?.map(({ text }) => text) ?? ownWarnings(snapshot)
  return [state, ...notes.map(text => `⚠ ${text}`)].join(' · ')
}

const PROGRESS_CHUNKS = 8

// A running tests run's bar and count, e.g. `▰▰▰▱▱▱▱▱ 412/840`.
export const progressText = ({ done, total }: RunProgress) => {
  const filled = total > 0 ? Math.min(PROGRESS_CHUNKS, Math.floor((done * PROGRESS_CHUNKS) / total)) : 0
  return `${'▰'.repeat(filled)}${'▱'.repeat(PROGRESS_CHUNKS - filled)} ${done}/${total}`
}

// A text cut to `width` cells, ending in an ellipsis when cut; nothing when no room is left for it.
export const fitTo = (text: string, width: number) => {
  if (cells(text) <= width) { return text }
  if (width < 2) { return '' }
  return `${cut(text, width - 1, width - 1)[0]}…`
}

// The status's leading emoji apart from its text, so the row can draw it in a box of its own (#719).
export const statusParts = (snapshot: Snapshot) => {
  const text = status(snapshot)
  const icon = /^\p{Emoji_Presentation}/u.exec(text)?.[0] ?? ''
  return { icon, text: text.slice(icon.length).trimStart() }
}

// Each of the issue machine's row states as the pane draws it (issue-marks.ts). A loop older than the mod sends only
// the icon (#658).
export const STATUS_ICONS: Record<string, string> = {
  MERGED: '✅',
  CLOSED: '🚫',
  NEEDS_KEVIN: '🙋',
  WORKING: '🟡',
  CONFLICTED: '🩹',
  TESTING: '⏳',
  TESTS_FAILED: '❌',
  MERGING: '🚀',
  PR: '🏷️',
  DELIVERING: '📦',
  UNCLAIMED: '● ',
}

export const AT_WORK = '🤖'

export const rowIcon = (issue: Issue) => {
  if (issue.atWork) { return AT_WORK }
  return (issue.status && STATUS_ICONS[issue.status]) ?? issue.icon ?? (issue.state === 'closed' ? '✓' : '')
}

export const row = ({ number, title, progress }: Issue, phase: string | undefined) => {
  const count = progress ? ` (${progress.done}/${progress.total})` : ''
  return [`#${number} ${title}${count}`, phase].filter(Boolean).join(' ')
}

export const byline = ({ author, labels }: IssueDetail) => [author, ...(labels.length > 0 ? [labels.join(', ')] : [])].join(' · ')

const lines = (text: string) => text.split('\n').length

// Claude Code opens an inline pane at a third of the terminal unless asked for more, caps it to what chat spares,
// and lets a size the person dragged or keyed win.
// The issue view's Diff tab draws this many lines at most: the host refuses a tree over 20000 nodes (#870).
export const DIFF_TAB = 1000

// The Agent log tab's newest rows.
export const AGENT_LOG = 40

const commentRows = (comments: IssueDetail['comments']) => comments.reduce((sum, { body }) => sum + 2 + lines(body), 0)

// Back and the tabs on one row and the rule under it, then the tab's own rows; the Issue tab opens with the title, byline and URL.
const tabRows = (issue: IssueDetail, tab: Opened['tab']) => {
  const pr = issue.pullRequest
  if (tab === 'agent') { return 2 + AGENT_LOG }
  if (tab === 'pr' && pr) { return 1 + lines(pr.body || ' ') + commentRows(pr.comments) }
  if (tab === 'diff' && pr) { return Math.min(pr.diff.length, DIFF_TAB) + 1 }
  if (tab === 'pr' || tab === 'diff') { return 1 }
  return 3 + lines(issue.body || ' ') + commentRows(issue.comments)
}

export const wanted = (snapshot: Snapshot, { number, issue, tab }: Opened) => {
  if (number === 0) { return 1 + (snapshot.issues.length > 0 ? 2 : 0) + snapshot.issues.length + failureRowCount(snapshot) }
  if (!issue) { return 3 }
  return 2 + tabRows(issue, tab)
}

export const cliPath = (root: string) => `${root.replace(/\/[^/]+\/?$/, '')}/dist/cli.js`
