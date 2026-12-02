import { atom, read, update } from 'claude-code'
import type { Hook, Register, UiPressArgument } from 'claude-code'

import type { FixerStep, Issue, IssueDetail, Main, Opened, Release, Snapshot } from '../types'

// The mod draws what `tf state --json` reads. tf's loop is `tf run`, which the mod starts when none runs.
// tf's loop starts no agents, so the mod starts the red fixer as a subagent, from what `tf fixer --json` derives.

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

const about = (repo: string | undefined) =>
  [
    'This Claude Code session runs beside tf (twilight factory), which runs a CI state machine on this repository:',
    'it decides when to start the tests on main, tracks whether main is green, and turns on auto-merge for every open pull request.',
    ...(repo ? [`GitHub repository: ${repo}`] : []),
    'For live state run `tf status` in Bash: it prints the state of main, the open issues, the pull requests and the recent runs on main, and changes nothing.',
    '',
    "You file Kevin's issues and answer his questions. Kevin talks to you here; agents do the coding.",
    "- When Kevin raises a bug, request, idea or follow-up, file it right away with `gh issue create`. Don't ask first. One concern per issue, plus links, run IDs or file paths as context.",
    '- Quote Kevin where his words are fit for an issue, cleaned up as needed; otherwise paraphrase. Never put profanity in issues.',
    "- When Kevin asks what's going on, answer from `tf status`.",
    '',
    "A failing main is the fixer's job, not yours or Kevin's.",
    "- When a run on main fails, tf starts its fixer, which files the issue labeled red and fixes forward. Don't file issues for it, start agents on it, or report it to Kevin.",
    '- STOP with that issue open is correct: the fixer is on it. It is not a bug.',
    '',
    'Never ask Kevin for permission. tf is meant to run without him.',
    "- When the next step is clear, take it and say what you did. Don't ask whether to proceed.",
    '- A change to the state machine or stored state still opens as a draft pull request; Kevin approves it there, not up front.',
    '',
    'Keep replies short.',
    '- Say one thing at a time, and only what Kevin needs to act on.',
    "- No status he didn't ask for. No lists of options unless he asks for them.",
  ].join('\n')

const cliPath = (root: string) => `${root.replace(/\/[^/]+\/?$/, '')}/dist/cli.js`

export const register: Register = on => {
  // Keeps two refreshes from starting fixers at once, before the first shows in the session's agents.
  let tending = false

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
      if (fresh.repo) { await daemon(fresh.repo).catch(() => undefined) }
    }
    // systemd refuses a second unit of the same name, so every session asks and one loop runs per repository.
    // Each session also runs a unit that lives as long as its Claude Code process and wants the loop; the loop
    // stops once no unit wants it, so it outlives every session but the last.
    const daemon = async (repo: string) => {
      const git = await $.process.run(['git', 'rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: e.cwd })
      const checkout = git.stdout.trim().replace(/\/\.git$/, '')
      const token = (await $.env.get('GH_TOKEN')) ? ['--setenv=GH_TOKEN'] : []
      const name = repo.replaceAll(/[^A-Za-z0-9]+/g, '-')
      const claude = (await $.process.run(['sh', '-c', 'echo $PPID'])).stdout.trim()
      await $.process.run(['systemd-run', '--user', '--collect', `--unit=tf-session-${name}-${claude}`, `--property=Wants=tf-run-${name}.service`, 'tail', `--pid=${claude}`, '-f', '/dev/null'])
      await $.process.run(['systemd-run', '--user', '--collect', `--unit=tf-run-${name}`, '--property=StopWhenUnneeded=yes', `--working-directory=${checkout}`, ...token, 'node', cli, 'run'])
    }
    await $.command.register({ name: 'twilightfactory', description: 'Show twilight factory: the state of main and the issues' })
    void $.ui.open({ id: PANE, title: TITLE })
    void refresh()
    $.clock.every(REFRESH_MS, () => void refresh())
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
