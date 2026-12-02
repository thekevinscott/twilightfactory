import type { EngineInterface } from 'claude-code'

import type { FixerStep, Main } from '../types'
import { refusal } from './session'

const FIXER_DIR = /\/\.worktrees\/red-\d+$/
const DONE = ['completed', 'failed', 'killed']

// A fixer at work is a subagent of this session in a red-<run> worktree.
// `tf fixer` adds the fixer's worktree, so a read-only session doesn't call it and shows no phase.
async function fixerStep($: EngineInterface, cli: string, cwd: string): Promise<string | undefined> {
  if (await refusal($, cwd, 'agent')) { return undefined }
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

const needsFixer = ({ state, fixing = [] }: Main) => state === 'FILE_ISSUE' || (state === 'STOP' && fixing.length > 0)

// Keeps two refreshes from starting fixers at once, before the first shows in the session's agents.
let tending = false

export async function tend($: EngineInterface, cli: string, cwd: string, main: Main | undefined) {
  if (!(main && needsFixer(main)) || tending) { return }
  tending = true
  try {
    return await fixerStep($, cli, cwd)
  } finally {
    tending = false
  }
}
