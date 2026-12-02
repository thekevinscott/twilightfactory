import type { Issue, IssueDetail, Main, Snapshot } from '../types'

// The text the pane shows for tf's state.

export const diffColor = (line: string) => {
  if (/^\+(?!\+\+)/.test(line)) { return 'diffAdded' }
  return /^-(?!--)/.test(line) ? 'diffRemoved' : undefined
}

const label = ({ state, running, fixing = [] }: Main) => {
  if (state === 'STOP' && running) { return `🟢 tests running (${running})` }
  if (state === 'STOP' && fixing.length > 0) { return `🟠 fixing #${fixing.join(' #')}` }
  if (state === 'STOP') { return '🟢' }
  if (state.startsWith('GO_')) { return '🔵 tests due' }
  if (state === 'FILE_ISSUE') { return '🟠 fixing' }
  return state
}

export const status = ({ main, error, warning }: Snapshot) => {
  const state = error ?? (main ? label(main) : '⚪ checking')
  return warning ? `${state} · ⚠ ${warning}` : state
}

export const row = ({ number, title, state, icon, progress }: Issue, phase: string | undefined) => {
  const head = icon ?? (state === 'closed' ? '✓' : '')
  const count = progress ? ` (${progress.done}/${progress.total})` : ''
  return [head, `#${number} ${title}${count}`, phase].filter(Boolean).join(' ')
}

export const byline = ({ author, labels }: IssueDetail) => [author, ...(labels.length > 0 ? [labels.join(', ')] : [])].join(' · ')
