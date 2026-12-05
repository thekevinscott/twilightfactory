import { atom, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import { resize } from './pane'

const expanded = atom({ plugin: 'tf', key: 'expanded' } as const, [] as number[], { shape: 'expanded-1' })

// Enter on an epic's disclosure cell opens or closes its sub-issues (#980).
export async function toggleEpic($: EngineInterface, epic: number) {
  await update($, expanded, all => (all.includes(epic) ? all.filter(n => n !== epic) : [...all, epic]))
  await resize($)
}
