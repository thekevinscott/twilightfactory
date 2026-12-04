import { atom, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import { wrapDiff } from './format'
import { run } from './home'
import { PANE, resize } from './pane'
import type { Render$ } from './pane'

const diff = atom({ plugin: 'tf', key: 'diff' } as const, [] as string[], { shape: 'diff-1' })
const diffPage = atom({ plugin: 'tf', key: 'diffPage' } as const, 0, { shape: 'diff-page-1' })

// The review view: the diff since the last review, which takes the pane over until back.
export async function openReview($: Render$, columns: number, from?: string) {
  const raw = from
    ? await run($, ['git', 'diff', '--no-color', `${from}..refs/remotes/origin/main`]).then(
      ({ exitCode, stdout, stderr }) => (exitCode === 0 ? stdout.replace(/\n$/, '').replaceAll('\t', '    ').split('\n') : [`couldn't read the diff: ${stderr.trim()}`]),
    )
    : ['No review yet: reviews/ has no record to start from']
  const lines = wrapDiff(raw, columns)
  await resize($, lines, 0)
  await update($, diffPage, () => 0)
  await update($, diff, () => lines)
  // The ring keeps its place in the pane, so it would land on a file's header, not back.
  await $.ui.focus({ requestId: PANE, key: 'back' })
}

export async function turnPage($: EngineInterface, lines: string[], page: number) {
  await resize($, lines, page)
  await update($, diffPage, () => page)
  await $.ui.focus({ requestId: PANE, key: 'back' })
}

export function closeReview($: EngineInterface) { void update($, diff, () => []).then(() => resize($)) }
