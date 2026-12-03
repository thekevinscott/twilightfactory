import type { Issue, IssueDetail, Main, Opened, Snapshot } from '../types'

// The text the pane shows for tf's state.

export const BACK = '← back'

export const diffColor = (line: string) => {
  if (/^\+(?!\+\+)/.test(line)) { return 'diffAdded' }
  return /^-(?!--)/.test(line) ? 'diffRemoved' : undefined
}

const label = ({ state, running, fixing = [], phase }: Main) => {
  if (state === 'STOP' && running) { return `🟢 tests running (${running})` }
  if (state === 'STOP' && fixing.length > 0 && phase === 'question') { return `🔴 stuck · fixer gave up on #${fixing.join(' #')} · waiting on Kevin` }
  if (state === 'STOP' && fixing.length > 0) { return `🟠 fixing #${fixing.join(' #')}` }
  if (state === 'STOP') { return '🟢' }
  if (state.startsWith('GO_')) { return '🔵 tests due' }
  if (state === 'FILE_ISSUE') { return '🟠 fixing' }
  return state
}

export const status = ({ main, error, warning, behind, readOnly }: Snapshot) => {
  const state = error ?? [main ? label(main) : '⚪ checking', ...(readOnly ? ['read-only: another session is active'] : [])].join(' · ')
  const lag = behind ? [`main is ${behind} commit${behind === 1 ? '' : 's'} behind origin/main`] : []
  return [state, ...[...lag, ...(warning ? [warning] : [])].map(text => `⚠ ${text}`)].join(' · ')
}

// The status's leading emoji apart from its text, so the row can draw it in a box of its own (#719).
export const statusParts = (snapshot: Snapshot) => {
  const text = status(snapshot)
  const icon = /^\p{Emoji_Presentation}/u.exec(text)?.[0] ?? ''
  return { icon, text: text.slice(icon.length).trimStart() }
}

// An epic's title leads with ▸ while collapsed and ▾ while expanded.
const marker = (open: boolean) => (open ? '▾' : '▸')

export const rowIcon = ({ state, icon }: Issue) => icon ?? (state === 'closed' ? '✓' : '')

export const row = ({ number, title, progress }: Issue, phase: string | undefined, open = false) => {
  const tree = progress ? marker(open) : ''
  const count = progress ? ` (${progress.done}/${progress.total})` : ''
  return [tree, `#${number} ${title}${count}`, phase].filter(Boolean).join(' ')
}

export const byline = ({ author, labels }: IssueDetail) => [author, ...(labels.length > 0 ? [labels.join(', ')] : [])].join(' · ')

const lines = (text: string) => text.split('\n').length

// The approval view: its ask, the draft and its files, the others waiting, and the draft's body, which over-counts
// by its first line.
const approvalRows = ({ approvals: [pr, ...others] = [] }: IssueDetail) =>
  pr ? 3 + pr.files.length + lines(pr.body) + (others.length > 0 ? 1 + others.length : 0) : 0

// Claude Code opens an inline pane at a third of the terminal unless asked for more, caps it to what chat spares,
// and lets a size the person dragged or keyed win.
export const wanted = ({ issues }: Snapshot, { number, issue }: Opened) => {
  if (number === 0) { return 1 + issues.length }
  if (!issue) { return 2 }
  return 3 + approvalRows(issue) + lines(issue.body || ' ') + issue.comments.reduce((sum, { body }) => sum + 2 + lines(body), 0)
}

export const cliPath = (root: string) => `${root.replace(/\/[^/]+\/?$/, '')}/dist/cli.js`

// Node ends a crash's stderr with its version, so a crash shows its error line instead of the last line.
export const crashReason = (stderr: string, exitCode: number) => {
  const output = stderr.trim().split('\n')
  const line = output.find(text => /^\w*Error\b/.test(text)) ?? output.findLast(text => text && !/^Node\.js v/.test(text))
  return line?.replace(/^tf: /, '') || `exit ${exitCode}`
}

export const failed = (reason: string): Snapshot => ({ issues: [], error: reason })
