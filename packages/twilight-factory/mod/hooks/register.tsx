import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import type { Issue, Main, Snapshot } from '../types'

// The mod only draws. Every fact comes from `tf state --json`, which reads GitHub and changes nothing,
// so a copy loaded in every session does no harm.

const PANE = 'tf'
const TITLE = 'twilight factory'
const REFRESH_MS = 60_000

const snapshot = atom({ plugin: 'tf', key: 'snapshot' } as const, { issues: [] } as Snapshot, { shape: 'snapshot-1' })

const label = ({ state, running, fixing = [] }: Main) => {
  if (state === 'STOP' && running) { return `🟢 tests running (${running})` }
  if (state === 'STOP' && fixing.length > 0) { return `🟠 fixing #${fixing.join(' #')}` }
  if (state === 'STOP') { return '🟢' }
  if (state.startsWith('GO_')) { return '🔵 tests due' }
  if (state === 'FILE_ISSUE') { return '🟠 fixing' }
  return state
}

const status = ({ main, error }: Snapshot) => error ?? (main ? label(main) : '⚪ checking')

const row = ({ number, title, state, progress }: Issue) => {
  const done = state === 'closed' ? '✓ ' : ''
  const count = progress ? ` (${progress.done}/${progress.total})` : ''
  return `${done}#${number} ${title}${count}`
}

const failed = (reason: string): Snapshot => ({ issues: [], error: `tf: ${reason}` })

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const refresh = async () => {
      const cli = `${$.plugin.root}/../dist/cli.js`
      const fresh = await $.process
        .run(['node', cli, 'state', '--json'], { cwd: e.cwd })
        .then(
          ({ exitCode, stdout, stderr }): Snapshot => (exitCode === 0 ? JSON.parse(stdout) : failed(stderr.trim().split('\n').at(-1) || `exit ${exitCode}`)),
          (error: unknown) => failed(error instanceof Error ? error.message : String(error)),
        )
      // A failed read keeps the issues last shown.
      await update($, snapshot, last => (fresh.error ? { ...last, error: fresh.error } : fresh))
      $.ui.status(`tf ${status(await read($, snapshot))}`)
    }
    await $.command.register({ name: 'tf', description: 'Show twilight factory: the state of main and the issues' })
    void $.ui.open({ id: PANE, title: TITLE })
    void refresh()
    $.clock.every(REFRESH_MS, () => void refresh())
    return next(e)
  })

  on('command.run', { command: 'tf' }, async $ => {
    await $.ui.open({ id: PANE, title: TITLE })
    return { text: 'tf pane opened' }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    const shown = await read($, snapshot)
    const room = Math.max(1, (e.viewport?.rows ?? 24) - 3)
    return (
      <Box flexDirection="column">
        <Text>{status(shown)}</Text>
        {shown.issues.slice(0, room).map(issue => (
          <Text dimColor={issue.state === 'closed'}>{row(issue)}</Text>
        ))}
      </Box>
    )
  })
}
