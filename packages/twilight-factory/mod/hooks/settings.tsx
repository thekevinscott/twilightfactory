import { read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import { FAILED, runJson, runOk } from './failure'
import { cliPath } from './format'
import { PANE, resize, settings } from './pane'
import type { Ui } from './pane'

// Settings are kept apart from the status menu's actions (#959): a view of this checkout's .twilightfactory/state.json,
// read and written through tf's CLI, one row per key, edited in place (#1004).

const REFOCUS_MS = 50

export const SETTINGS_ICON = '⚙'

const NONE = 'No settings yet.'

const ESC_HINT = 'Esc back'

const inputKey = (key: string) => `setting-${key}`

const shownValue = (value: unknown) => (typeof value === 'string' ? value : JSON.stringify(value))

async function load($: EngineInterface) {
  const { value, failure } = await runJson<Record<string, unknown>>($, ['node', cliPath($.plugin.root), 'settings', '--json'])
  await update($, settings, last => ({ open: last.open, ...(value ? { values: value } : { failure }) }))
  await resize($)
  return value
}

export async function openSettings($: EngineInterface) {
  await update($, settings, () => ({ open: true }))
  const values = await load($)
  const [first] = Object.keys(values ?? {})
  $.clock.after(REFOCUS_MS, () => void $.ui.focus({ requestId: PANE, key: first ? inputKey(first) : 'settings-back' }).catch(() => undefined))
}

async function closeSettings($: EngineInterface) {
  await update($, settings, () => ({ open: false }))
  await resize($)
  $.clock.after(REFOCUS_MS, () => void $.ui.focus({ requestId: PANE, key: 'settings' }).catch(() => undefined))
}

async function save($: EngineInterface, key: string, value: string) {
  const failure = await runOk($, ['node', cliPath($.plugin.root), 'set', key, value])
  if (failure) { $.ui.toast(`tf: couldn't set ${key}: ${FAILED[failure]}`) }
  await load($)
}

export const settingsOpen = async ($: EngineInterface) => (await read($, settings)).open

// The key goes on unanswered after 50 ms, so closeSettings is not awaited.
export function settingsKeys(on: Parameters<Register>[0]) {
  on('ui.key', { component: 'Pane', requestId: PANE, key: 'escape' }, async ($, e, next) => {
    if (!(await settingsOpen($))) { return next(e) }
    void closeSettings($)
    return {}
  })
}

export async function settingsView($: EngineInterface, { Box, Button, Input, Text }: Ui) {
  const { values, failure } = await read($, settings)
  const entries = Object.entries(values ?? {})
  const empty = failure ? <Text color="error">{`tf ${FAILED[failure]}`}</Text> : <Text dimColor={true}>{values ? NONE : 'loading…'}</Text>
  return (
    <Box flexDirection="column">
      <Button key="settings-back" plain={true} onPress={() => void closeSettings($)}>
        <Text dimColor={true}>{ESC_HINT}</Text>
      </Button>
      {entries.length === 0
        ? empty
        : entries.map(([key, value], index) => (
            <Input
              key={inputKey(key)}
              label={key}
              value={shownValue(value)}
              submitLabel="save"
              autoFocus={index === 0 ? true : undefined}
              onSubmit={text => void save($, key, text)}
            />
          ))}
    </Box>
  )
}
