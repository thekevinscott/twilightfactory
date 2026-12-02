import { atom, read } from 'claude-code'
import type { Register } from 'claude-code'
import type { Snapshot } from '../types'

// The pane and the atom register.tsx draws from, named the same so both modules share them. register.tsx is
// past biome's file length, so new hooks live in modules of their own.
const PANE = 'tf'
const TITLE = 'twilight factory'
const snapshot = atom({ plugin: 'tf', key: 'snapshot' } as const, { issues: [] } as Snapshot, { shape: 'snapshot-1' })

// Up from an empty prompt takes the pane, as tf's own does; Escape hands the keys back.
export const register: Register = on => {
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
