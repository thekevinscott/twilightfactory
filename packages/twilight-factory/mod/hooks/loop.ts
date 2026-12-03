import type { EngineInterface } from 'claude-code'

// A loop that started before tf's code was last built runs old code. One from before `tf run` exited on new code
// never stops by itself (#658), so the mod stops it and starts it again below.
async function stopIfStale($: EngineInterface, cli: string, unit: string) {
  const shown = await $.process.run(['systemctl', '--user', 'show', '--timestamp=unix', '-P', 'ExecMainStartTimestamp', unit])
  const started = /^@(?<seconds>\d+)$/m.exec(shown.stdout)?.groups?.seconds
  if (!started) { return }
  const dist = cli.replace(/\/[^/]+$/, '')
  const newer = await $.process.run(['find', dist, '-name', '*.js', '-newermt', `@${started}`, '-print', '-quit'])
  if (newer.stdout.trim()) { await $.process.run(['systemctl', '--user', 'stop', unit]) }
}

// systemd refuses a second unit of the same name, so every session asks and one loop runs per repository.
// Each session also runs a unit that lives as long as its Claude Code process and wants the loop; the loop
// stops once no unit wants it, so it outlives every session but the last.
async function daemon($: EngineInterface, cli: string, repo: string, checkout: string) {
  const token = (await $.env.get('GH_TOKEN')) ? ['--setenv=GH_TOKEN'] : []
  const name = repo.replaceAll(/[^A-Za-z0-9]+/g, '-')
  const claude = (await $.process.run(['sh', '-c', 'echo $PPID'])).stdout.trim()
  await $.process.run(['systemd-run', '--user', '--collect', `--unit=tf-session-${name}-${claude}`, `--property=Wants=tf-run-${name}.service`, 'tail', `--pid=${claude}`, '-f', '/dev/null'])
  await stopIfStale($, cli, `tf-run-${name}.service`)
  // The loop pulls main over SSH (#689). A loaded unit keeps the environment it was made with, so the key goes
  // through the user manager for this one start, which reaches the loop on either path below.
  const ssh = await $.env.get('GIT_SSH_COMMAND')
  if (ssh) { await $.process.run(['systemctl', '--user', 'set-environment', `GIT_SSH_COMMAND=${ssh}`]) }
  const run = await $.process.run(['systemd-run', '--user', '--collect', `--unit=tf-run-${name}`, '--property=StopWhenUnneeded=yes', `--working-directory=${checkout}`, ...token, 'node', cli, 'run'])
  // A loop that exited stays loaded while a session's unit wants it, and systemd-run refuses a loaded name (#698).
  if (run.exitCode !== 0) { await $.process.run(['systemctl', '--user', 'start', `tf-run-${name}.service`]) }
  if (ssh) { await $.process.run(['systemctl', '--user', 'unset-environment', 'GIT_SSH_COMMAND']) }
  return claude
}

// The repository as tf names it, read from git so the loop starts even when `tf state` doesn't answer (#724).
export async function originRepo($: EngineInterface, cwd: string) {
  const origin = await $.process.run(['git', 'remote', 'get-url', 'origin'], { cwd })
  return /github\.com[:/](?<name>.+?)(?:\.git)?$/.exec(origin.stdout.trim())?.groups?.name
}

// Starts tf's loop for the repository unless one runs, and reads whether this session may write.
// tf's loop lets one session per repository write; any other reads. Writes ask it with `tf write`.
export async function startLoop($: EngineInterface, cli: string, cwd: string, repo: string) {
  const git = await $.process.run(['git', 'rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd })
  const checkout = git.stdout.trim().replace(/\/\.git$/, '')
  const session = await daemon($, cli, repo, checkout).catch(() => undefined)
  if (!session) { return { checkout, readOnly: undefined } }
  const active = await $.process.run(['node', cli, 'active', '--json'], { cwd })
  const readOnly = active.exitCode === 0 && [null, session].every(pid => pid !== (JSON.parse(active.stdout) as { session: string | null }).session)
  return { checkout, readOnly }
}
