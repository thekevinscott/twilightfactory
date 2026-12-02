import type { EngineInterface } from 'claude-code'

// An issue agent, as the mod starts one: in `.worktrees/issue-<N>`, described `issue #<N>`. Claude Code lists
// the session's cwd for an agent spawned with a `cwd` of its own, so the description is the one sure sign.
const ISSUE_AGENT = /^issue #(?<issue>\d+)$/

// As tf does: an issue agent whose worktree changed nothing for too long is taken for dead or stuck, and stopped.
export async function stopIdle($: EngineInterface, cli: string, cwd: string) {
  const agents = await $.agent.list()
  for (const { id, description, taskStatus, startTime } of agents) {
    const issue = description.match(ISSUE_AGENT)?.groups?.issue
    if (!issue || (taskStatus !== 'pending' && taskStatus !== 'running')) { continue }
    const { exitCode, stdout } = await $.process.run(['node', cli, 'idle', issue, '--since', String(startTime), '--json'], { cwd })
    if (exitCode !== 0 || !JSON.parse(stdout).idle) { continue }
    const { deny } = await $.tool.call({ tool: 'TaskStop', task_id: id })
    $.ui.toast(deny ? `tf: could not stop the idle agent on #${issue}: ${deny}` : `tf: stopped the agent on #${issue}: its worktree changed nothing for too long`)
  }
}
