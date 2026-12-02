import type { EngineInterface } from 'claude-code'

import type { FixerStep } from '../types'

const FIXER_DIR = /\/\.worktrees\/red-\d+$/
const DONE = ['completed', 'failed', 'killed']

// A fixer at work is a subagent of this session in a red-<run> worktree.
export async function fixerStep($: EngineInterface, cli: string, cwd: string): Promise<string | undefined> {
  const working = (await $.agent.list()).some(agent => FIXER_DIR.test(agent.cwd) && !DONE.includes(agent.taskStatus))
  const { exitCode, stdout, stderr } = await $.process.run(['node', cli, 'fixer', '--json', ...(working ? ['--working'] : [])], { cwd })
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
