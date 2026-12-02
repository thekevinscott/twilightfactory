import { atom, read, update } from 'claude-code'
import type { EngineInterface, Hook, Register, UiPressArgument } from 'claude-code'

import { fillSlots, followUps, resolveConflicts, reviewSpecs, startAgent } from './agents'
import { FADE_MS, HOLD_MS, TICK_MS, envMs, hex } from './fade'
import { fixerStep } from './fixer'
import { followNotices } from './notices'
import { BACK, byline, cliPath, failed, row, status, wanted } from './format'
import { diffView } from './diff'
import { MENU_ROWS, menuItems, runChoice } from './menu'
import { cut } from './release'
import { liveAgents, runningButtons } from './running'
import { approvalPress, approvalView } from './approval'
import { about, flakeAuditor } from './prompts'
import type { Fading, Issue, Main, Opened, RunMenu, Running, Snapshot } from '../types'

// The mod draws what `tf state --json` reads; Kevin's answers to drafts go through `tf approve` and `tf reject`. tf's loop is `tf run`, which the mod starts when none runs.
// tf's loop starts no agents, so the mod starts the red fixer as a subagent, from what `tf fixer --json` derives.
// /flakes starts tf's flake auditor as a subagent.
// With `[agents] auto` on, the mod starts the agents itself, as Claude Code subagents.
// The agents run here, as subagents of this session: tf's process starts none.
// The mod runs the issue agents, so it replaces a stopped one as tf does, through `tf follow-up`.
// Agents run here as subagents: a conflict resolver on each head `tf conflicts --json` marks.
// The status row's menu starts a tests run on main or turns auto mode on or off, as tf's own does.

const PANE = 'tf'
const TITLE = 'twilight factory'
const REFRESH_MS = 60_000
const AGENTS_MS = 2000
const START_AGENT = 'start agent'

const snapshot = atom({ plugin: 'tf', key: 'snapshot' } as const, { issues: [] } as Snapshot, { shape: 'snapshot-1' })

const opened = atom({ plugin: 'tf', key: 'opened' } as const, { number: 0 } as Opened, { shape: 'opened-1' })

const diff = atom({ plugin: 'tf', key: 'diff' } as const, [] as string[], { shape: 'diff-1' })

const fading = atom({ plugin: 'tf', key: 'fading' } as const, { now: 0, issues: [] } as Fading, { shape: 'fading-1' })

const menu = atom({ plugin: 'tf', key: 'menu' } as const, { open: false } as RunMenu, { shape: 'menu-1' })

const agents = atom({ plugin: 'tf', key: 'agents' } as const, [] as Running[], { shape: 'agents-1' })

const refreshAgents = async ($: EngineInterface) => {
  const live = await liveAgents($)
  if (JSON.stringify(live) !== JSON.stringify(await read($, agents))) { await update($, agents, () => live) }
}

const needsFixer = ({ state, fixing = [] }: Main) => state === 'FILE_ISSUE' || (state === 'STOP' && fixing.length > 0)

type Render$ = Parameters<Hook<'ui.render'>>[0]

const openReview = async ($: Render$, from?: string) => {
  const lines = from
    ? await $.process.run(['git', 'diff', '--no-color', `${from}..refs/remotes/origin/main`]).then(
      ({ exitCode, stdout, stderr }) => (exitCode === 0 ? stdout.replace(/\n$/, '').replaceAll('\t', '    ').split('\n') : [`couldn't read the diff: ${stderr.trim()}`]),
    )
    : ['No review yet: reviews/ has no record to start from']
  await resize($, lines)
  await update($, diff, () => lines)
  // The ring keeps its place in the pane, so it would land on a file's header, not back.
  await $.ui.focus({ requestId: PANE, key: 'back' })
}

type Ui = ReturnType<Render$['ui']['resolve']>

const statusRow = ($: Render$, ui: Ui, shown: Snapshot, live: Running[]) => {
  const { Box, Button, Text } = ui
  const toggleMenu = async () => {
    await update($, menu, last => ({ open: !last.open }))
    await resize($)
  }
  const { review, release = { due: false } } = shown
  const pressReview = () => void openReview($, review?.from)
  const pressRelease = () => void cut($, release)
  const watch = ({ element }: UiPressArgument) => void $.ui.view({ agentId: element.slice('agent:'.length) })
  return (
    <Box flexDirection="row" gap={2}>
      <Button key="status" plain={true} onPress={toggleMenu}>
        <Text>{status(shown)}</Text>
      </Button>
      {runningButtons(ui, live, watch)}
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

// The checkout the session runs in, where the menu's commands run.
let cwd: string | undefined

// The status row's menu, open under it until a pick.
const statusMenu = async ($: Render$, ui: Ui, autoMode: boolean) => {
  const choose = async ({ element }: UiPressArgument) => {
    await update($, menu, () => ({ open: false }))
    await resize($)
    // The next refresh reads auto mode back from the file; until then the menu shows the turn.
    if ((await runChoice($, cwd, element, autoMode)) && element === 'auto') { await update($, snapshot, last => ({ ...last, autoMode: !autoMode })) }
  }
  return (await read($, menu)).open ? menuItems(ui, autoMode, choose) : []
}

// Re-opening an open pane sets its rows anew; a pane the person closed stays closed.
let paneRows = 0
const resize = async ($: EngineInterface, review?: string[]) => {
  const shownDiff = review ?? (await read($, diff))
  const shownIssue = await read($, opened)
  // The review takes the pane over: its back row, then the diff.
  const next = shownDiff.length > 0 ? 1 + shownDiff.length : wanted(await read($, snapshot), shownIssue) + (shownIssue.number === 0 && (await read($, menu)).open ? MENU_ROWS : 0)
  if (next === paneRows || (await $.ui.panes()).every(pane => pane.id !== PANE)) { return }
  paneRows = next
  await $.ui.open({ id: PANE, title: TITLE, rows: paneRows })
}

// The pane's fade timings, read once a session starts.
let hold = HOLD_MS
let duration = FADE_MS

export const register: Register = on => {
  // Keeps two refreshes from starting fixers at once, before the first shows in the session's agents.
  let tending = false
  // One refresh at a time: a slow one must not overlap the next tick, or it starts a second agent in a worktree.
  let refreshing = false
  // One journal follower per session, started once the repository is known.
  let journaling = false

  on('session.start', async ($, e, next) => {
    ;({ cwd } = e)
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
      const session = await daemon(repo, checkout).catch(() => undefined)
      // tf's loop lets one session per repository write; any other reads. Writes ask it with `tf write`.
      if (session) {
        const active = await $.process.run(['node', cli, 'active', '--json'], { cwd: e.cwd })
        const readOnly = active.exitCode === 0 && [null, session].every(pid => pid !== (JSON.parse(active.stdout) as { session: string | null }).session)
        await update($, snapshot, last => ({ ...last, readOnly }))
      }
      await resolveConflicts($, cli, checkout).catch(() => undefined)
      if (auto) { await fillSlots($, e.cwd, repo, auto).catch(() => undefined) }
    }
    const refresh = async () => {
      if (refreshing) { return }
      refreshing = true
      try {
        await refreshOnce()
      } finally {
        refreshing = false
      }
    }
    const refreshOnce = async () => {
      const fresh = await $.process
        .run(['node', cli, 'state', '--json'], { cwd: e.cwd })
        .then(
          ({ exitCode, stdout, stderr }): Snapshot => (exitCode === 0 ? JSON.parse(stdout) : failed(stderr.trim().split('\n').at(-1) || `exit ${exitCode}`)),
          (error: unknown) => failed(error instanceof Error ? error.message : String(error)),
        )
      if (!fresh.error) { fresh.phase = await tend(fresh.main).catch(() => undefined) }
      const { issues: previous } = await read($, snapshot)
      // A failed read keeps the issues last shown.
      await update($, snapshot, last => (fresh.error ? { ...last, error: fresh.error } : { ...fresh, readOnly: last.readOnly }))
      if (!(fresh.error || fresh.issuesError)) { await track(previous, fresh.issues) }
      $.ui.status(`tf ${status(await read($, snapshot))}`)
      await resize($)
      if (fresh.repo) { await atRepo(fresh.repo, fresh.auto) }
      await followUps($, cli, e.cwd).catch(() => undefined)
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
      return claude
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
    $.clock.every(AGENTS_MS, () => void refreshAgents($).catch(() => undefined))
    if ((await read($, fading)).issues.length > 0) { ticking = $.clock.every(TICK_MS, () => void tick()) }
    return next(e)
  })

  on('prompt.compose', async ($, e, next) => {
    const { sections } = await next(e)
    const { repo } = await read($, snapshot)
    return { sections: [...sections, { id: 'tf:about', text: about(repo), scope: 'session' as const }] }
  })

  on('command.run', { command: 'twilightfactory' }, async $ => {
    paneRows = wanted(await read($, snapshot), await read($, opened))
    await $.ui.open({ id: PANE, title: TITLE, rows: paneRows })
    return { text: 'tf pane opened' }
  })

  // Kevin starts an audit by hand, so tf's machines are unchanged (#520). It starts in the session's checkout,
  // which it only reads: each fix gets a worktree of its own.
  on('command.run', { command: 'flakes' }, async $ => {
    const { deny } = await $.agent.spawn({ prompt: flakeAuditor, description: 'flake audit' })
    return { text: deny ? `tf: couldn't start the flake auditor: ${deny}` : 'tf: started the flake auditor' }
  })

  on('agent.spawn', async ($, e, next) => {
    const started = await next(e)
    void refreshAgents($).catch(() => undefined)
    return started
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const ui = $.ui.resolve(e)
    const { Box, Button, Markdown, Text } = ui
    // The review takes the pane over until back, as tf's own takes its window: a pane opened from a press here would open behind this one.
    const shownDiff = await read($, diff)
    if (shownDiff.length > 0) { return diffView(ui, shownDiff, () => void update($, diff, () => []).then(() => resize($))) }
    const shown = await read($, snapshot)
    const faded = await read($, fading)
    const shownIssue = await read($, opened)
    const { number, issue: detail, error } = shownIssue
    if (number !== 0) {
      const back = async () => {
        await update($, opened, () => ({ number: 0 }))
        await resize($)
      }
      const set = (change: (last: Opened) => Opened) => update($, opened, change)
      const run = (argv: string[]) => $.process.run(['node', cliPath($.plugin.root), ...argv])
      const press = approvalPress(set, run, number, detail)
      // A Button, not `ui.key`: Claude Code 2.1.332, which the specs pin, has no `ui.key` (#569).
      const startHere = () => {
        if (cwd && shown.repo) { void startAgent($, cwd, shown.repo, number) }
      }
      return (
        <Box flexDirection="column">
          <Box flexDirection="row" gap={2}>
            <Button key="back" plain={true} onPress={back}>
              <Text dimColor={true}>{BACK}</Text>
            </Button>
            <Button key="start-agent" plain={true} hotkey="a" onPress={startHere}>{START_AGENT}</Button>
          </Box>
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
    const items = await statusMenu($, ui, shown.autoMode ?? false)
    const room = Math.max(1, (e.viewport?.rows ?? 24) - 3 - items.length)
    // A row is a Button, keyed by its number, so ctrl+x tab, the arrows and Enter reach it.
    // Enter drills down into the issue, as tf's own pane does, until back.
    const pick = async ({ element }: UiPressArgument) => {
      const picked = Number(element.slice(1))
      await update($, opened, () => ({ number: picked }))
      const { exitCode, stdout, stderr } = await $.process.run(['node', cliPath($.plugin.root), 'issue', String(picked), '--json'])
      const loaded: Opened = exitCode === 0 ? { number: picked, issue: JSON.parse(stdout) } : { number: picked, error: stderr.trim().split('\n').at(-1) || `exit ${exitCode}` }
      await update($, opened, last => (last.number === picked ? loaded : last))
      await resize($)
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
        {statusRow($, ui, shown, await read($, agents))}
        {items}
        {rows.slice(0, room).map((issue, index) => (
          <Box key={`#${issue.number}`} height={1} overflow="hidden">
            <Button key={`#${issue.number}`} plain={true} autoFocus={index === 0 || undefined} onPress={pick}>
              <Text color={color(issue)} dimColor={issue.state === 'closed' && !starts.has(issue.number)}>
                {row(issue, shown.main?.fixing?.includes(issue.number) ? shown.phase : undefined)}
                {issue.note ? <Text dimColor={true}>{`  ${issue.note}`}</Text> : null}
              </Text>
            </Button>
          </Box>
        ))}
      </Box>
    )
  })
}
