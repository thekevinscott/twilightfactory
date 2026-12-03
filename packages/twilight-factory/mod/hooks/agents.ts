import type { EngineInterface } from 'claude-code'

import { crashReason } from './format'
import { owns } from './issue'
import { agentTask } from './prompts'
import { refusal } from './session'
import type { FollowUp } from '../types'
import { ISSUE_WORKTREE, issueBranch, issueWorktree } from './worktree'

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

// Each `.worktrees/issue-<N>` whose agent stopped gets a new one, or goes to Kevin, as tf decides.
export async function followUps($: EngineInterface, cli: string, cwd: string) {
  const listed = await $.process.run(['git', 'worktree', 'list', '--porcelain'], { cwd })
  const dirs = listed.stdout.split('\n').filter(line => line.startsWith('worktree ')).map(line => line.slice('worktree '.length))
  const agents = await $.agent.list()
  const working = agents.filter(({ taskStatus }) => taskStatus === 'pending' || taskStatus === 'running')
  const stopped = dirs.flatMap(dir => {
    const issue = dir.match(ISSUE_WORKTREE)?.groups?.issue
    return issue && !working.some(owns(Number(issue))) ? [{ dir, issue }] : []
  })
  // `tf follow-up` comments on the issue, so it is a write too.
  if (stopped.length === 0 || (await refusal($, cwd, 'agent'))) { return }
  for (const { dir, issue } of stopped) {
    const { exitCode, stdout } = await $.process.run(['node', cli, 'follow-up', issue, '--json'], { cwd })
    const { prompt }: FollowUp = exitCode === 0 ? JSON.parse(stdout) : { phase: 'waiting' }
    if (!prompt) { continue }
    const { deny } = await $.agent.spawn({ prompt, description: `issue #${issue}`, cwd: dir })
    $.ui.toast(deny ? `tf: no agent on #${issue}: ${deny}` : `tf: new agent on #${issue}`)
  }
}
