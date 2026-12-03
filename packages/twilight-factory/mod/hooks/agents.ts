import type { EngineInterface } from 'claude-code'

import { crashReason } from './format'
import { owns } from './issue'
import { agentTask } from './prompts'
import { refusal } from './session'
import type { Auto, Conflict, FollowUp, SpecReview } from '../types'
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

const AT_WORK = new Set(['pending', 'running', 'waiting'])

// Auto mode (#306): each refresh fills the free slots, counting the agents this mod has at work in the session.
export async function fillSlots($: EngineInterface, cwd: string, repo: string, { ready, maxRunning }: Auto) {
  const busy = (await $.agent.list()).filter(agent => agent.spawnedBy === 'tf' && AT_WORK.has(agent.status)).length
  const fresh = ready.slice(0, Math.max(0, maxRunning - busy))
  // Each refresh asks again, so a refused session stays quiet: the status row already says read-only.
  if (fresh.length === 0 || (await refusal($, cwd, 'agent'))) { return }
  for (const issue of fresh) {
    await spawnAgent($, cwd, repo, issue)
  }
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

// The CLI comments on each pull request it hands out, so each gets one reviewer across sessions and restarts.
export async function reviewSpecs($: EngineInterface, cli: string, cwd: string) {
  if (await refusal($, cwd, 'agent')) { return }
  const { exitCode, stdout } = await $.process.run(['node', cli, 'spec-reviews', '--json'], { cwd })
  if (exitCode !== 0) { return }
  for (const { number, prompt } of JSON.parse(stdout) as SpecReview[]) {
    await $.agent.spawn({ prompt, description: `spec review #${number}`, cwd })
  }
}

// The head is marked on GitHub before the spawn, so no other session or later refresh starts a second.
export async function resolveConflicts($: EngineInterface, cli: string, checkout: string) {
  if (await refusal($, checkout, 'agent')) { return }
  const { exitCode, stdout } = await $.process.run(['node', cli, 'conflicts', '--json'], { cwd: checkout })
  if (exitCode !== 0) { return }
  for (const { number, task } of JSON.parse(stdout) as Conflict[]) {
    const { deny } = await $.agent.spawn({ prompt: task, description: `resolve conflicts in #${number}`, model: 'haiku', cwd: checkout })
    $.ui.toast(deny ? `tf: no conflict resolver on #${number}: ${deny}` : `tf: resolving conflicts in #${number}`)
  }
}
