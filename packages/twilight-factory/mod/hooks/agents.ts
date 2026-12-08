import type { EngineInterface } from 'claude-code'

import { markRefused, markWorking, readState } from './agent-requests'
import { clearBusy, markBusy } from './busy'
import { run } from './home'
import { exited, FAILED, REFUSED_TOAST, runOk, spawnDenied, thrown } from './failure'
import { cliPath } from './format'
import { workingOn } from './issue'
import { refusal } from './session'
import { issueBranch, issueWorktree } from './worktree'
import { workerType } from './worker'

// The issue agents the mod starts as subagents of this session. Each gets tf's own task and the claim label, so tf adopts
// it and delivers its commits: the agent never reaches GitHub itself (#1131).

// A new agent there would mark the state file working and hold back what tf is about to deliver (#1184).
async function undelivered($: EngineInterface, dir: string) {
  const { exitCode, stdout } = await run($, ['git', 'rev-list', '--count', 'HEAD', '--not', '--remotes=origin'], { cwd: dir })
  return exitCode === 0 && Number(stdout.trim()) > 0
}

// Finished agents restarted with no press meant for them (#1461), so a finished one takes a second press within the window.
// A restart on purpose stays (#1250).
const CONFIRM_MS = 5000
let pressed: { issue: number; at: number } | undefined

async function confirmed($: EngineInterface, dir: string, issue: number) {
  if ((await readState($, `${dir}/.state/agent/agent.json`)).state !== 'complete') { return true }
  const now = await $.clock.now()
  const again = pressed?.issue === issue && now - pressed.at < CONFIRM_MS
  pressed = again ? undefined : { issue, at: now }
  return again
}

// A worktree left by an earlier start with no agent in it gets the new agent (#941).
async function spawnAgent($: EngineInterface, cwd: string, issue: number) {
  if ((await $.agent.list()).some(workingOn(issue))) {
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
  } else if (await undelivered($, dir)) {
    $.ui.toast(`tf: no agent on #${issue}: unpushed commits`)
    return
  } else if (!(await confirmed($, dir, issue))) {
    $.ui.toast(`tf: #${issue} is done: press a again for a new agent`)
    return
  }
  const cli = cliPath($.plugin.root)
  const argv = ['node', cli, 'prompt', 'issue', String(issue)]
  const task = await run($, argv, { cwd: top })
  if (task.exitCode !== 0 || !task.stdout) {
    $.ui.toast(`tf: no agent on #${issue}: ${FAILED[exited($, argv, task)]}`)
    return
  }
  const description = `issue #${issue}`
  const stateFile = `${dir}/.state/agent/agent.json`
  const worker = await workerType($)
  if (worker.error !== undefined) {
    await markRefused($, stateFile, 'unregistered', worker.error)
    $.ui.toast(`tf: no agent on #${issue}: ${FAILED.unregistered}`, REFUSED_TOAST)
    return
  }
  const { deny, agentId } = await $.agent.spawn({ prompt: task.stdout, description, subagentType: worker.agent, cwd: dir })
  if (deny) {
    const kind = spawnDenied($, description, deny)
    await markRefused($, stateFile, kind, deny)
    $.ui.toast(`tf: no agent on #${issue}: ${FAILED[kind]}`, REFUSED_TOAST)
    return
  }
  // A state file left complete by an earlier agent would have tf deliver this one's first commit as finished (#1169).
  if (agentId && (await $.fs.exists(stateFile))) { await markWorking($, stateFile, agentId) }
  const unclaimed = await runOk($, ['node', cli, 'claim', String(issue), '--started'], { cwd: top })
  $.ui.toast(unclaimed ? `tf: agent on #${issue}, but couldn't claim it: ${FAILED[unclaimed]}` : `tf: agent on #${issue}`)
}

export async function startAgent($: EngineInterface, cwd: string, issue: number) {
  markBusy($, `#${issue}`)
  try {
    const refused = await refusal($, cwd, 'agent')
    if (refused) {
      $.ui.toast(`tf: no agent on #${issue}: ${FAILED[refused]}`)
      return
    }
    await spawnAgent($, cwd, issue).catch((error: unknown) => $.ui.toast(`tf: no agent on #${issue}: git ${FAILED[thrown($, ['git'], error)]}`))
  } finally {
    clearBusy($, `#${issue}`)
  }
}
