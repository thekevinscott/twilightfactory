import { atom, read, update } from 'claude-code'
import type { Hook, Register, UiPressArgument } from 'claude-code'

import { fillSlots, followUps, resolveConflicts, reviewSpecs } from './agents'
import { FADE_MS, HOLD_MS, TICK_MS, envMs, hex } from './fade'
import { fixerStep } from './fixer'
import { followNotices } from './notices'
import { byline, diffColor, row, status } from './format'
import { approvalPress, approvalView } from './approval'
import { about, flakeAuditor } from './prompts'
import type { Fading, Issue, Main, Opened, Release, Snapshot } from '../types'

// The mod draws what `tf state --json` reads; Kevin's answers to drafts go through `tf approve` and `tf reject`. tf's loop is `tf run`, which the mod starts when none runs.
// tf's loop starts no agents, so the mod starts the red fixer as a subagent, from what `tf fixer --json` derives.
// /flakes starts tf's flake auditor as a subagent.
// With `[agents] auto` on, the mod starts the agents itself, as Claude Code subagents.
// The agents run here, as subagents of this session: tf's process starts none.
// The mod runs the issue agents, so it replaces a stopped one as tf does, through `tf follow-up`.
// Agents run here as subagents: a conflict resolver on each head `tf conflicts --json` marks.

const PANE = 'tf'
const TITLE = 'twilight factory'
const BACK = '← back'
const REFRESH_MS = 60_000

const snapshot = atom({ plugin: 'tf', key: 'snapshot' } as const, { issues: [] } as Snapshot, { shape: 'snapshot-1' })

const opened = atom({ plugin: 'tf', key: 'opened' } as const, { number: 0 } as Opened, { shape: 'opened-1' })

const diff = atom({ plugin: 'tf', key: 'diff' } as const, [] as string[], { shape: 'diff-1' })

const fading = atom({ plugin: 'tf', key: 'fading' } as const, { now: 0, issues: [] } as Fading, { shape: 'fading-1' })

const needsFixer = ({ state, fixing = [] }: Main) => state === 'FILE_ISSUE' || (state === 'STOP' && fixing.length > 0)

type Render$ = Parameters<Hook<'ui.render'>>[0]

const openReview = async ($: Render$, from?: string) => {
  const lines = from
    ? await $.process.run(['git', 'diff', '--no-color', `${from}..refs/remotes/origin/main`]).then(
      ({ exitCode, stdout, stderr }) => (exitCode === 0 ? stdout.replace(/\n$/, '').replaceAll('\t', '    ').split('\n') : [`couldn't read the diff: ${stderr.trim()}`]),
    )
    : ['No review yet: reviews/ has no record to start from']
  await update($, diff, () => lines)
}

const cut = async ($: Render$, { due, sha, tag, since }: Release) => {
  if (!(due && sha)) {
    $.ui.toast('tf: no release due')
    return
  }
  const answer = await $.ui.ask(`${since}, up to the last green commit. Release ${sha.slice(0, 7)} as ${tag}?`, ['Release', 'Cancel']).catch(() => 'Cancel')
  if (answer !== 'Release') { return }
  const { exitCode, stdout, stderr } = await $.process.run(['node', cliPath($.plugin.root), 'release', sha])
  $.ui.toast(exitCode === 0 ? `tf: ${stdout.trim()}` : stderr.trim() || `tf: release exited ${exitCode}`)
}

type Ui = ReturnType<Render$['ui']['resolve']>

const stay = () => undefined

const diffView = ($: Render$, { Box, Button, Text }: Ui, lines: string[]) => {
  const back = () => void update($, diff, () => [])
  return (
    <Box flexDirection="column">
      <Button key="back" plain={true} autoFocus={true} onPress={back}>
        <Text dimColor={true}>{BACK}</Text>
      </Button>
      {/* A file's header is a Button, so Tab walks the diff file by file; the arrows scroll by a line. */}
      {lines.map((line, index) =>
        line.startsWith('diff --git ') ? (
          <Box key={line} height={1} overflow="hidden">
            <Button key={line} plain={true} onPress={stay}>
              <Text>{line}</Text>
            </Button>
          </Box>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: a diff's lines repeat, and their order is their identity.
          <Text key={`${index}`} color={diffColor(line)} wrap="truncate-end">{line || ' '}</Text>
        ),
      )}
    </Box>
  )
}

const statusRow = ($: Render$, { Box, Button, Text }: Ui, shown: Snapshot) => {
  const { review, release = { due: false } } = shown
  const pressReview = () => void openReview($, review?.from)
  const pressRelease = () => void cut($, release)
  return (
    <Box flexDirection="row" gap={2}>
      <Text>{status(shown)}</Text>
      {review ? (
        <Button key="review" plain={true} onPress={pressReview}>
          <Text color={review.full ? 'error' : 'warning'}>{review.text}</Text>
        </Button>
      ) : null}
      <Button key="release" plain={true} onPress={pressRelease}>
        <Text bold={release.due} color={release.due ? 'warning' : undefined} dimColor={!release.due}>{release.due ? 'release due' : 'release'}</Text>
      </Button>
    </Box>
  )
}

const failed = (reason: string): Snapshot => ({ issues: [], error: `tf: ${reason}` })

const cliPath = (root: string) => `${root.replace(/\/[^/]+\/?$/, '')}/dist/cli.js`

// The pane's fade timings, read once a session starts.
let hold = HOLD_MS
let duration = FADE_MS

export const register: Register = on => {
  // Keeps two refreshes from starting fixers at once, before the first shows in the session's agents.
  let tending = false
  // One follow-up pass at a time, so a slow refresh doesn't start a second agent in a worktree.
  let following = false
  // One journal follower per session, started once the repository is known.
  let journaling = false

  on('session.start', async ($, e, next) => {
    const cli = cliPath($.plugin.root)
    const tend = async (main: Main | undefined) => {
      if (!(main && needsFixer(main)) || tending) { return }
      tending = true
      try {
        return await fixerStep($, cli, e.cwd)
      } finally {
        tending = false
      }
    }
    const journal = (repo: string) => {
      if (journaling) { return }
      journaling = true
      void followNotices($, repo).catch(() => undefined)
    }
    hold = envMs(await $.env.get('TF_FADE_HOLD_MS'), HOLD_MS)
    duration = Number(await $.env.get('TF_FADE_MS')) || FADE_MS
    let ticking: { cancel: () => void } | undefined
    const tick = async () => {
      const now = await $.clock.now()
      const { issues } = await update($, fading, last => ({ now, issues: last.issues.filter(({ start }) => now - start < hold + duration) }))
      if (issues.length === 0) {
        ticking?.cancel()
        ticking = undefined
      }
    }
    // An issue that leaves the open list stays as a purple row, holds at full colour, then fades and goes.
    const track = async (previous: Issue[], current: Issue[]) => {
      const still = new Set(current.map(({ number }) => number))
      const now = await $.clock.now()
      const { issues } = await update($, fading, last => {
        const kept = last.issues.filter(({ issue }) => !still.has(issue.number))
        const known = new Set(kept.map(({ issue }) => issue.number))
        const gone = previous.filter(({ number }) => !(still.has(number) || known.has(number)))
        return { now, issues: [...kept, ...gone.map(issue => ({ issue: { ...issue, state: 'closed' as const, icon: '✅' }, start: now }))] }
      })
      if (issues.length > 0 && ticking === undefined) { ticking = $.clock.every(TICK_MS, () => void tick()) }
    }
    const atRepo = async (repo: string, auto: Snapshot['auto']) => {
      journal(repo)
      const git = await $.process.run(['git', 'rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: e.cwd })
      const checkout = git.stdout.trim().replace(/\/\.git$/, '')
      await daemon(repo, checkout).catch(() => undefined)
      await resolveConflicts($, cli, checkout).catch(() => undefined)
      if (auto) { await fillSlots($, e.cwd, repo, auto).catch(() => undefined) }
    }
    const refresh = async () => {
      const fresh = await $.process
        .run(['node', cli, 'state', '--json'], { cwd: e.cwd })
        .then(
          ({ exitCode, stdout, stderr }): Snapshot => (exitCode === 0 ? JSON.parse(stdout) : failed(stderr.trim().split('\n').at(-1) || `exit ${exitCode}`)),
          (error: unknown) => failed(error instanceof Error ? error.message : String(error)),
        )
      if (!fresh.error) { fresh.phase = await tend(fresh.main).catch(() => undefined) }
      const { issues: previous } = await read($, snapshot)
      // A failed read keeps the issues last shown.
      await update($, snapshot, last => (fresh.error ? { ...last, error: fresh.error } : fresh))
      if (!(fresh.error || fresh.issuesError)) { await track(previous, fresh.issues) }
      $.ui.status(`tf ${status(await read($, snapshot))}`)
      if (fresh.repo) { await atRepo(fresh.repo, fresh.auto) }
      if (!following) {
        following = true
        await followUps($, cli, e.cwd).catch(() => undefined)
        following = false
      }
    }
    // systemd refuses a second unit of the same name, so every session asks and one loop runs per repository.
    // Each session also runs a unit that lives as long as its Claude Code process and wants the loop; the loop
    // stops once no unit wants it, so it outlives every session but the last.
    const daemon = async (repo: string, checkout: string) => {
      const token = (await $.env.get('GH_TOKEN')) ? ['--setenv=GH_TOKEN'] : []
      const name = repo.replaceAll(/[^A-Za-z0-9]+/g, '-')
      const claude = (await $.process.run(['sh', '-c', 'echo $PPID'])).stdout.trim()
      await $.process.run(['systemd-run', '--user', '--collect', `--unit=tf-session-${name}-${claude}`, `--property=Wants=tf-run-${name}.service`, 'tail', `--pid=${claude}`, '-f', '/dev/null'])
      await $.process.run(['systemd-run', '--user', '--collect', `--unit=tf-run-${name}`, '--property=StopWhenUnneeded=yes', `--working-directory=${checkout}`, ...token, 'node', cli, 'run'])
    }
    await $.command.register({ name: 'twilightfactory', description: 'Show twilight factory: the state of main and the issues' })
    await $.command.register({ name: 'flakes', description: 'Start an agent that finds flaky tests and fixes the root cause of each' })
    void $.ui.open({ id: PANE, title: TITLE })
    void refresh()
    void reviewSpecs($, cli, e.cwd).catch(() => undefined)
    $.clock.every(envMs(await $.env.get('TF_REFRESH_MS'), REFRESH_MS) || REFRESH_MS, () => {
      void refresh()
      void reviewSpecs($, cli, e.cwd).catch(() => undefined)
    })
    if ((await read($, fading)).issues.length > 0) { ticking = $.clock.every(TICK_MS, () => void tick()) }
    return next(e)
  })

  on('prompt.compose', async ($, e, next) => {
    const { sections } = await next(e)
    const { repo } = await read($, snapshot)
    return { sections: [...sections, { id: 'tf:about', text: about(repo), scope: 'session' as const }] }
  })

  on('command.run', { command: 'twilightfactory' }, async $ => {
    await $.ui.open({ id: PANE, title: TITLE })
    return { text: 'tf pane opened' }
  })

  // Kevin starts an audit by hand, so tf's machines are unchanged (#520). It starts in the session's checkout,
  // which it only reads: each fix gets a worktree of its own.
  on('command.run', { command: 'flakes' }, async $ => {
    const { deny } = await $.agent.spawn({ prompt: flakeAuditor, description: 'flake audit' })
    return { text: deny ? `tf: couldn't start the flake auditor: ${deny}` : 'tf: started the flake auditor' }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const ui = $.ui.resolve(e)
    const { Box, Button, Markdown, Text } = ui
    // The review takes the pane over until back, as tf's own takes its window: a pane opened from a press here would open behind this one.
    const shownDiff = await read($, diff)
    if (shownDiff.length > 0) { return diffView($, ui, shownDiff) }
    const shown = await read($, snapshot)
    const faded = await read($, fading)
    const shownIssue = await read($, opened)
    const { number, issue: detail, error } = shownIssue
    if (number !== 0) {
      const back = () => update($, opened, () => ({ number: 0 }))
      const set = (change: (last: Opened) => Opened) => update($, opened, change)
      const run = (argv: string[]) => $.process.run(['node', cliPath($.plugin.root), ...argv])
      const press = approvalPress(set, run, number, detail)
      return (
        <Box flexDirection="column">
          <Button key="back" plain={true} onPress={back}>
            <Text dimColor={true}>{BACK}</Text>
          </Button>
          {detail ? (
            <Box flexDirection="column">
              <Text bold={true}>{`#${detail.number} ${detail.title}`}</Text>
              <Text dimColor={true}>{byline(detail)}</Text>
              {approvalView(ui, detail, shownIssue, press)}
              <Markdown text={detail.body || '_No description._'} />
              {detail.comments.map(({ author, createdAt, body }) => (
                <Box key={`${author}-${createdAt}`} flexDirection="column" marginTop={1}>
                  <Text bold={true}>{`${author} ${createdAt.slice(0, 10)}`}</Text>
                  <Markdown text={body} />
                </Box>
              ))}
            </Box>
          ) : (
            <Text dimColor={!error} color={error ? 'error' : undefined}>{error ?? `#${number} loading…`}</Text>
          )}
        </Box>
      )
    }
    const room = Math.max(1, (e.viewport?.rows ?? 24) - 3)
    // A row is a Button, keyed by its number, so ctrl+x tab, the arrows and Enter reach it.
    // Enter drills down into the issue, as tf's own pane does, until back.
    const pick = async ({ element }: UiPressArgument) => {
      const picked = Number(element.slice(1))
      await update($, opened, () => ({ number: picked }))
      const { exitCode, stdout, stderr } = await $.process.run(['node', cliPath($.plugin.root), 'issue', String(picked), '--json'])
      const loaded: Opened = exitCode === 0 ? { number: picked, issue: JSON.parse(stdout) } : { number: picked, error: stderr.trim().split('\n').at(-1) || `exit ${exitCode}` }
      await update($, opened, last => (last.number === picked ? loaded : last))
    }
    // Newest first, as tf state lists them, so a fading row keeps its place.
    const starts = new Map(faded.issues.map(({ issue, start }) => [issue.number, start]))
    const rows = [...shown.issues, ...faded.issues.map(({ issue }) => issue)].sort((a, b) => b.number - a.number)
    const color = (issue: Issue) => {
      const start = starts.get(issue.number)
      return start === undefined ? undefined : hex(Math.min(1, Math.max(0, 1 - (faded.now - start - hold) / duration)))
    }
    return (
      <Box flexDirection="column">
        {statusRow($, ui, shown)}
        {rows.slice(0, room).map((issue, index) => (
          <Box key={`#${issue.number}`} height={1} overflow="hidden">
            <Button key={`#${issue.number}`} plain={true} autoFocus={index === 0 || undefined} onPress={pick}>
              <Text color={color(issue)} dimColor={issue.state === 'closed' && !starts.has(issue.number)}>{row(issue, shown.main?.fixing?.includes(issue.number) ? shown.phase : undefined)}</Text>
            </Button>
          </Box>
        ))}
      </Box>
    )
  })
}
