import type { EngineInterface } from 'claude-code'

// systemd refuses a second unit of the same name, so every session asks and one loop runs per repository.
// Each session also runs a unit that lives as long as its Claude Code process and wants the loop; the loop
// stops once no unit wants it, so it outlives every session but the last.
const daemon = async ($: EngineInterface, cli: string, repo: string, checkout: string) => {
  const token = (await $.env.get('GH_TOKEN')) ? ['--setenv=GH_TOKEN'] : []
  const name = repo.replaceAll(/[^A-Za-z0-9]+/g, '-')
  const claude = (await $.process.run(['sh', '-c', 'echo $PPID'])).stdout.trim()
  await $.process.run(['systemd-run', '--user', '--collect', `--unit=tf-session-${name}-${claude}`, `--property=Wants=tf-run-${name}.service`, 'tail', `--pid=${claude}`, '-f', '/dev/null'])
  await $.process.run(['systemd-run', '--user', '--collect', `--unit=tf-run-${name}`, '--property=StopWhenUnneeded=yes', `--working-directory=${checkout}`, ...token, 'node', cli, 'run'])
  return claude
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
