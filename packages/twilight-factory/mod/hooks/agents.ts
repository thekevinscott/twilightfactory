import type { EngineInterface } from 'claude-code'

import { clearBusy, markBusy } from './busy'
import { run } from './home'
import { denied, exited, FAILED, thrown } from './failure'
import { owns } from './issue'
import { agentTask } from './prompts'
import { refusal } from './session'
import { issueBranch, issueWorktree } from './worktree'

// The issue agents the mod starts as subagents of this session.

// A worktree left by an earlier start with no agent in it gets the new agent (#941).
async function spawnAgent($: EngineInterface, cwd: string, repo: string, issue: number) {
  if ((await $.agent.list()).some(owns(issue))) {
    $.ui.toast(`tf: agent already on #${issue}`)
    return
  }
  const top = (await run($, ['git', 'rev-parse', '--show-toplevel'], { cwd })).stdout.trim()
  const dir = issueWorktree(top, issue)
  if (!(await $.fs.exists(dir))) {
    await run($, ['git', 'fetch', '-q', 'origin', 'main'], { cwd: top })
    const argv = ['git', 'worktree', 'add', '-q', dir, '-b', issueBranch(issue), 'origin/main']
    const added = await run($, argv, { cwd: top })
    if (added.exitCode !== 0) {
      $.ui.toast(`tf: no agent on #${issue}: git ${FAILED[exited($, argv, added)]}`)
      return
    }
  }
  const description = `issue #${issue}`
  const { deny } = await $.agent.spawn({ prompt: agentTask(repo, issue), description, cwd: dir })
  $.ui.toast(deny ? `tf: no agent on #${issue}: ${FAILED[denied($, description, deny)]}` : `tf: agent on #${issue}`)
}

export async function startAgent($: EngineInterface, cwd: string, repo: string, issue: number) {
  markBusy($, `#${issue}`)
  try {
    const refused = await refusal($, cwd, 'agent')
    if (refused) {
      $.ui.toast(`tf: no agent on #${issue}: ${FAILED[refused]}`)
      return
    }
    await spawnAgent($, cwd, repo, issue).catch((error: unknown) => $.ui.toast(`tf: no agent on #${issue}: git ${FAILED[thrown($, ['git'], error)]}`))
  } finally {
    clearBusy($, `#${issue}`)
  }
}
