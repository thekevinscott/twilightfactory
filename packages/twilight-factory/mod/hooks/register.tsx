import { atom, read, update } from 'claude-code'
import type { EngineInterface, Hook, Register, UiPressArgument } from 'claude-code'

import type { Auto, FixerStep, Issue, IssueDetail, Main, Opened, Release, Snapshot } from '../types'

// The mod draws what `tf state --json` reads. tf's loop is `tf run`, which the mod starts when none runs.
// tf's loop starts no agents, so the mod starts the red fixer as a subagent, from what `tf fixer --json` derives.
// /flakes starts tf's flake auditor as a subagent.
// With `[agents] auto` on, the mod starts the agents itself, as Claude Code subagents.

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

// tf's flake auditor (flake-auditor.ts, #520), with the gh CLI for tf's GitHub tools.
const flakeAuditor = [
  'You audit this repository\'s tests for flaky ones and fix each at its root. A flaky test fails on some runs and passes on others with the same code: a race, a timing budget too tight for a loaded runner, a wait on the wrong thing, shared state between tests, an unpinned clock or port.',
  '',
  '1. List the recent tests.yml runs on main with `gh run list --workflow tests.yml --branch main`. Read each failed run\'s logs with `gh run view <id> --log-failed`.',
  '2. A test is flaky when it failed in one run and passed in another on the same commit, or failed now and then on unrelated commits with no change to it or the code it checks. Read the specs under `tests/specs/` and their fixtures too: a test that waits a fixed time, races a timer, or depends on another test\'s state is flaky even with no failure on record yet.',
  '3. Leave a failing main to the fixer: skip the tests that failed in the newest run when it failed, and anything an open issue labeled `red` covers.',
  '4. For each flaky test, find the root cause. Never weaken an assertion, add a retry, `.skip` it, or stretch a timeout to hide the failure: fix what makes it nondeterministic.',
  '5. Per flaky test, one issue and one pull request. File the issue with `gh issue create`, naming the test, the runs it failed and passed in, and the root cause. Then make a worktree for the fix from origin/main, `git worktree add .worktrees/flake-<issue> -b flake-<issue> origin/main`, and work there. Never switch branches in the main checkout. Follow the repository\'s AGENTS.md.',
  '6. Push, open a pull request whose body says `Fixes #<issue>` with `gh pr create`, turn on auto-merge with `gh pr merge --auto --merge`, and check it with `gh workflow run pr-tests.yml --ref <branch>`: it runs each spec you changed several more times. If the change touches the state machine or adds stored state, open the pull request as a draft with `Needs Kevin\'s approval: changes the state machine` (or `adds stored state`) at the top of the body and skip auto-merge.',
  '7. If you find no flaky test, say so and stop.',
  '',
  'Audit the tests for flaky ones: read the tests.yml history on main and the specs, then fix the root cause of each flaky test in its own pull request.',
].join('\n')

const agentTask = (repo: string, issue: number) =>
  [
    `Work on issue #${issue}: https://github.com/${repo}/issues/${issue}`,
    '',
    'You work this one issue through to a pull request that fixes it.',
    `1. Read the issue and its comments with \`gh issue view ${issue} --comments\`. Follow the repository's AGENTS.md.`,
    `2. You start in your own worktree, on branch \`issue-${issue}\` from origin/main. Work there. Never switch branches in the main checkout.`,
    `3. Push, open a PR whose body says \`Fixes #${issue}\`, then turn on auto-merge with \`gh pr merge --auto --merge\`.`,
    '4. Stop there. tf watches the PR.',
  ].join('\n')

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
      if (fresh.repo && fresh.auto) { await fillSlots($, e.cwd, fresh.repo, fresh.auto).catch(() => undefined) }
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
    await $.command.register({ name: 'flakes', description: 'Start an agent that finds flaky tests and fixes the root cause of each' })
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
