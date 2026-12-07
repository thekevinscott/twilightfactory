import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import { clearBusy, markBusy } from './busy'
import { FAILED, runOk } from './failure'
import { cliPath, wrapDiff } from './format'
import { run, spawn } from './home'
import { eachLine } from './notices'
import { PANE, resize, session } from './pane'
import type { Render$ } from './pane'
import { refusal } from './session'

const diff = atom({ plugin: 'tf', key: 'diff' } as const, [] as string[], { shape: 'diff-1' })
const diffPage = atom({ plugin: 'tf', key: 'diffPage' } as const, 0, { shape: 'diff-page-1' })
// The review site's URL, once its server answers (#1208).
const reviewUrl = atom({ plugin: 'tf', key: 'reviewUrl' } as const, '', { shape: 'review-url-1' })
// The origin/main commit the review opened on: marking it reviewed leaves whatever merged since unreviewed.
const reviewing = atom({ plugin: 'tf', key: 'reviewing' } as const, '', { shape: 'reviewing-1' })

const MARK = 'Mark reviewed'
const CANCEL = 'Cancel'

// Past this the diff draws without the URL, which draws once its server answers.
const URL_WAIT_MS = 5000

// The server lives while this loop reads it, so until the mod unloads. A server this checkout already runs answers
// at once, and the call that found it ends. Resolves with the URL, or with nothing if the server printed none.
function serveReview($: EngineInterface) {
  const server = spawn($, { argv: ['node', cliPath($.plugin.root), 'review-server'], cwd: session.cwd })
  return new Promise<string | undefined>(resolve => {
    void eachLine(server, line => {
      if (!line.startsWith('http://')) { return }
      resolve(line)
      void read($, reviewUrl).then(shown => (shown === line ? undefined : update($, reviewUrl, () => line)))
    })
      .catch(() => undefined)
      .then(() => resolve(undefined))
  })
}

// The URL arriving after the diff draws re-renders a page of up to 2000 lines mid-review, which under load drops
// the page turn that follows (#1216). So the review waits a while for it and draws both at once.
function servedUrl($: EngineInterface, served: Promise<string | undefined>) {
  return Promise.race([served, $.clock.sleep(URL_WAIT_MS).then(() => undefined)])
}

// The review view: the diff since the last review, which takes the pane over until back.
export async function openReview($: Render$, columns: number, from?: string) {
  const served = serveReview($)
  const to = (await run($, ['git', 'rev-parse', 'refs/remotes/origin/main'])).stdout.trim()
  const raw = from
    ? await run($, ['git', 'diff', '--no-color', `${from}..${to}`]).then(
      ({ exitCode, stdout, stderr }) => (exitCode === 0 ? stdout.replace(/\n$/, '').replaceAll('\t', '    ').split('\n') : [`couldn't read the diff: ${stderr.trim()}`]),
    )
    : ['No review yet: reviews/ has no record to start from']
  const lines = wrapDiff(raw, columns)
  const url = await servedUrl($, served)
  if (url && url !== (await read($, reviewUrl))) { await update($, reviewUrl, () => url) }
  await resize($, lines, 0)
  await update($, reviewing, () => to)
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

// Text typed under the dialog's Other is Kevin's comments, and marks it reviewed too.
export async function markReviewed($: EngineInterface) {
  const sha = await read($, reviewing)
  if (!sha) { return }
  const short = sha.slice(0, 7)
  const answer = await $.ui.ask(`Comments typed under Other go in the record. Mark main as of ${short} reviewed?`, [MARK, CANCEL]).catch(() => CANCEL)
  if (answer === CANCEL) { return }
  markBusy($, 'mark')
  try {
    const refused = await refusal($, session.cwd, 'review')
    if (refused) {
      $.ui.toast(`tf: not marked reviewed: ${FAILED[refused]}`)
      return
    }
    const comments = answer === MARK ? '' : answer
    const failure = await runOk($, ['node', cliPath($.plugin.root), 'mark-reviewed', sha, '--comments', comments], { cwd: session.cwd })
    if (failure) {
      $.ui.toast(`tf: couldn't mark ${short} reviewed: ${FAILED[failure]}`)
      return
    }
    $.ui.toast(`tf: marked ${short} reviewed; its PR merges on its own`)
    closeReview($)
  } finally {
    clearBusy($, 'mark')
  }
}
