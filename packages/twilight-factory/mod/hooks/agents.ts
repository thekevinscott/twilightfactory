import type { EngineInterface } from 'claude-code'

import { crashReason } from './format'
import { agentTask } from './prompts'
import { refusal } from './session'
import { issueBranch, issueWorktree } from './worktree'

// The issue agents the mod starts as subagents of this session.

// Like tf's dispatch: an issue whose worktree exists already has an agent.
async function spawnAgent($: EngineInterface, cwd: string, repo: string, issue: number) {
  const top = (await $.process.run(['git', 'rev-parse', '--show-toplevel'], { cwd })).stdout.trim()
  const dir = issueWorktree(top, issue)
  await $.process.run(['git', 'fetch', '-q', 'origin', 'main'], { cwd: top })
  const added = await $.process.run(['git', 'worktree', 'add', '-q', dir, '-b', issueBranch(issue), 'origin/main'], { cwd: top })
  if (added.exitCode !== 0) {
    $.ui.toast(`tf: no agent on #${issue}: ${crashReason(added.stderr, added.exitCode)}`)
    return
  }
  const { deny } = await $.agent.spawn({ prompt: agentTask(repo, issue), description: `issue #${issue}`, cwd: dir })
  $.ui.toast(deny ? `tf: no agent on #${issue}: ${deny}` : `tf: agent on #${issue}`)
}

export async function startAgent($: EngineInterface, cwd: string, repo: string, issue: number) {
  const refused = await refusal($, cwd, 'agent')
  if (refused) {
    $.ui.toast(`tf: no agent on #${issue}: ${refused}`)
    return
  }
  await spawnAgent($, cwd, repo, issue)
}
