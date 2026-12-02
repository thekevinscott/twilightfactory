import type { EngineInterface } from 'claude-code'

import { cliPath } from './format'

let claude: Promise<string> | undefined

// The Claude Code process this mod runs in: sh's parent.
export function claudePid($: EngineInterface) {
  claude ??= $.process.run(['sh', '-c', 'echo $PPID']).then(({ stdout }) => stdout.trim())
  return claude
}

// tf's loop lets one Claude Code session per repository write (#623); every write the mod makes asks it first.
// Returns why the loop refuses, or undefined when the session may write. Exit 2 is no loop answering, which allows it.
export async function refusal($: EngineInterface, cwd: string | undefined, action: string) {
  const { exitCode, stderr } = await $.process.run(['node', cliPath($.plugin.root), 'write', action, '--session', await claudePid($)], { cwd })
  return exitCode === 0 || exitCode === 2 ? undefined : (stderr.trim().split('\n').at(-1) || `exit ${exitCode}`).replace(/^tf: /, '')
}
