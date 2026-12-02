import { atom, read, update } from 'claude-code'
import type { EngineInterface, Hook, Register, UiPressArgument } from 'claude-code'

import { about, agentTask, flakeAuditor } from './prompts'
import type { Auto, Conflict, FixerStep, FollowUp, Issue, IssueDetail, Main, Opened, Release, Snapshot, SpecReview } from '../types'

// The mod draws what `tf state --json` reads. tf's loop is `tf run`, which the mod starts when none runs.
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

const diffColor = (line: string) => {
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

const status = ({ main, error, warning }: Snapshot) => {
  const state = error ?? (main ? label(main) : '⚪ checking')
  return warning ? `${state} · ⚠ ${warning}` : state
}

const row = ({ number, title, state, icon, progress }: Issue, phase: string | undefined) => {
  const head = icon ?? (state === 'closed' ? '✓' : '')
  const count = progress ? ` (${progress.done}/${progress.total})` : ''
  return [head, `#${number} ${title}${count}`, phase].filter(Boolean).join(' ')
}

const needsFixer = ({ state, fixing = [] }: Main) => state === 'FILE_ISSUE' || (state === 'STOP' && fixing.length > 0)

const FIXER_DIR = /\/\.worktrees\/red-\d+$/
const DONE = ['completed', 'failed', 'killed']

const byline = ({ author, labels }: IssueDetail) => [author, ...(labels.length > 0 ? [labels.join(', ')] : [])].join(' · ')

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

// Like tf's dispatch: an issue whose worktree exists already has an agent.
const startAgent = async ($: EngineInterface, cwd: string, repo: string, issue: number) => {
  const top = (await $.process.run(['git', 'rev-parse', '--show-toplevel'], { cwd })).stdout.trim()
  const dir = `${top}/.worktrees/issue-${issue}`
  await $.process.run(['git', 'fetch', '-q', 'origin', 'main'], { cwd: top })
  const added = await $.process.run(['git', 'worktree', 'add', '-q', dir, '-b', `issue-${issue}`, 'origin/main'], { cwd: top })
  if (added.exitCode !== 0) {
    $.ui.toast(`tf: no agent on #${issue}: ${added.stderr.trim().split('\n').at(-1)}`)
    return
  }
  const { deny } = await $.agent.spawn({ prompt: agentTask(repo, issue), description: `issue #${issue}`, cwd: dir })
  $.ui.toast(deny ? `tf: no agent on #${issue}: ${deny}` : `tf: agent on #${issue}`)
}

const AT_WORK = new Set(['pending', 'running', 'waiting'])

// Auto mode (#306): each refresh fills the free slots, counting the agents this mod has at work in the session.
const fillSlots = async ($: EngineInterface, cwd: string, repo: string, { ready, maxRunning }: Auto) => {
  const busy = (await $.agent.list()).filter(agent => agent.spawnedBy === 'tf' && AT_WORK.has(agent.status)).length
  const fresh = ready.slice(0, Math.max(0, maxRunning - busy))
  for (const issue of fresh) {
    await startAgent($, cwd, repo, issue)
  }
}

const cliPath = (root: string) => `${root.replace(/\/[^/]+\/?$/, '')}/dist/cli.js`

const AGENT_WORKTREE = /\/\.worktrees\/issue-(?<issue>\d+)$/

// Each `.worktrees/issue-<N>` whose agent stopped gets a new one, or goes to Kevin, as tf decides.
const followUps = async ($: EngineInterface, cli: string, cwd: string) => {
  const listed = await $.process.run(['git', 'worktree', 'list', '--porcelain'], { cwd })
  const dirs = listed.stdout.split('\n').filter(line => line.startsWith('worktree ')).map(line => line.slice('worktree '.length))
  const agents = await $.agent.list()
  const working = new Set(agents.filter(({ taskStatus }) => taskStatus === 'pending' || taskStatus === 'running').map(agent => agent.cwd))
  for (const dir of dirs) {
    const issue = dir.match(AGENT_WORKTREE)?.groups?.issue
    if (!issue || working.has(dir)) { continue }
    const { exitCode, stdout } = await $.process.run(['node', cli, 'follow-up', issue, '--json'], { cwd })
    const { prompt }: FollowUp = exitCode === 0 ? JSON.parse(stdout) : { phase: 'waiting' }
    if (!prompt) { continue }
    const { deny } = await $.agent.spawn({ prompt, description: `issue #${issue}`, cwd: dir })
    $.ui.toast(deny ? `tf: no agent on #${issue}: ${deny}` : `tf: new agent on #${issue}`)
  }
}

export const register: Register = on => {
  // Keeps two refreshes from starting fixers at once, before the first shows in the session's agents.
  let tending = false
  // One follow-up pass at a time, so a slow refresh doesn't start a second agent in a worktree.
  let following = false

  on('session.start', async ($, e, next) => {
    const cli = cliPath($.plugin.root)
    // A fixer at work is a subagent of this session in a red-<run> worktree.
    const fix = async (): Promise<string | undefined> => {
      const working = (await $.agent.list()).some(agent => FIXER_DIR.test(agent.cwd) && !DONE.includes(agent.taskStatus))
      const { exitCode, stdout, stderr } = await $.process.run(['node', cli, 'fixer', '--json', ...(working ? ['--working'] : [])], { cwd: e.cwd })
      if (exitCode !== 0) {
        const reason = stderr.trim().split('\n').at(-1) || `exit ${exitCode}`
        $.ui.toast(`tf: fixer: ${reason}`)
        return undefined
      }
      const { phase, dir, prompt }: FixerStep = JSON.parse(stdout)
      if (prompt && dir) {
        const { deny } = await $.agent.spawn({ prompt, description: 'red fixer', cwd: dir })
        if (deny) { $.ui.toast(`tf: no fixer: ${deny}`) }
      }
      return phase
    }
    const tend = async (main: Main | undefined) => {
      if (!(main && needsFixer(main)) || tending) { return }
      tending = true
      try {
        return await fix()
      } finally {
        tending = false
      }
    }
    const refresh = async () => {
      const fresh = await $.process
        .run(['node', cli, 'state', '--json'], { cwd: e.cwd })
        .then(
          ({ exitCode, stdout, stderr }): Snapshot => (exitCode === 0 ? JSON.parse(stdout) : failed(stderr.trim().split('\n').at(-1) || `exit ${exitCode}`)),
          (error: unknown) => failed(error instanceof Error ? error.message : String(error)),
        )
      if (!fresh.error) { fresh.phase = await tend(fresh.main).catch(() => undefined) }
      // A failed read keeps the issues last shown.
      await update($, snapshot, last => (fresh.error ? { ...last, error: fresh.error } : fresh))
      $.ui.status(`tf ${status(await read($, snapshot))}`)
      if (fresh.repo) {
        const git = await $.process.run(['git', 'rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: e.cwd })
        const checkout = git.stdout.trim().replace(/\/\.git$/, '')
        await daemon(fresh.repo, checkout).catch(() => undefined)
        await resolve(checkout).catch(() => undefined)
      }
      if (fresh.repo && fresh.auto) { await fillSlots($, e.cwd, fresh.repo, fresh.auto).catch(() => undefined) }
      if (!following) {
        following = true
        await followUps($, cli, e.cwd).catch(() => undefined)
        following = false
      }
    }
    // The CLI comments on each pull request it hands out, so each gets one reviewer across sessions and restarts.
    const reviewSpecs = async () => {
      const { exitCode, stdout } = await $.process.run(['node', cli, 'spec-reviews', '--json'], { cwd: e.cwd })
      if (exitCode !== 0) { return }
      for (const { number, prompt } of JSON.parse(stdout) as SpecReview[]) {
        await $.agent.spawn({ prompt, description: `spec review #${number}`, cwd: e.cwd })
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
    // The head is marked on GitHub before the spawn, so no other session or later refresh starts a second.
    const resolve = async (checkout: string) => {
      const { exitCode, stdout } = await $.process.run(['node', cli, 'conflicts', '--json'], { cwd: checkout })
      if (exitCode !== 0) { return }
      for (const { number, task } of JSON.parse(stdout) as Conflict[]) {
        const { deny } = await $.agent.spawn({ prompt: task, description: `resolve conflicts in #${number}`, model: 'haiku', cwd: checkout })
        $.ui.toast(deny ? `tf: no conflict resolver on #${number}: ${deny}` : `tf: resolving conflicts in #${number}`)
      }
    }
    await $.command.register({ name: 'twilightfactory', description: 'Show twilight factory: the state of main and the issues' })
    await $.command.register({ name: 'flakes', description: 'Start an agent that finds flaky tests and fixes the root cause of each' })
    void $.ui.open({ id: PANE, title: TITLE })
    void refresh()
    void reviewSpecs().catch(() => undefined)
    $.clock.every(Number(await $.env.get('TF_REFRESH_MS')) || REFRESH_MS, () => {
      void refresh()
      void reviewSpecs().catch(() => undefined)
    })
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
    const { number, issue: detail, error } = await read($, opened)
    if (number !== 0) {
      const back = () => update($, opened, () => ({ number: 0 }))
      return (
        <Box flexDirection="column">
          <Button key="back" plain={true} onPress={back}>
            <Text dimColor={true}>{BACK}</Text>
          </Button>
          {detail ? (
            <Box flexDirection="column">
              <Text bold={true}>{`#${detail.number} ${detail.title}`}</Text>
              <Text dimColor={true}>{byline(detail)}</Text>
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
    return (
      <Box flexDirection="column">
        {statusRow($, ui, shown)}
        {shown.issues.slice(0, room).map((issue, index) => (
          <Box key={`#${issue.number}`} height={1} overflow="hidden">
            <Button key={`#${issue.number}`} plain={true} autoFocus={index === 0 || undefined} onPress={pick}>
              <Text dimColor={issue.state === 'closed'}>{row(issue, shown.main?.fixing?.includes(issue.number) ? shown.phase : undefined)}</Text>
            </Button>
          </Box>
        ))}
      </Box>
    )
  })
}
