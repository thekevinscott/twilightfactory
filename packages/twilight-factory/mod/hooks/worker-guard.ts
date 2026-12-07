import type { AgentReportInput, AgentReportResult, EngineInterface, Register } from 'claude-code'

// tf delivers its agents' work, so they may neither run gh nor push. Matched by name as well as type: an agent the
// model starts for an issue is general-purpose, and tf-worker's own hook never runs on it (#1131).
const TF_AGENT = /^(?:(?:issue|pr) #\d+|agent [\w.-]+)$/
// Only where gh runs: a commit message or file content may mention it (#1256).
const GH = /(?:^|[;&|\n]|\$\()\s*(?:\w+=\S*\s+)*gh(?:\s|$)/
const PUSH = /(?:^|[\s;&|(`])git(?:\s+-[cC]\s+\S+|\s+--?[\w-]+(?:=\S+)?)*\s+push(?:\s|$)/
// The QA agent stages situations on the sample repo itself (agents/qa/system.md, #1248); tf's own repo stays off limits.
const QA_AGENT = 'agent qa'
const onSampleRepo = (command: string) => command.includes('sample-repo') && !command.includes('thekevinscott/twilightfactory')
// The speed-of-tests agent reads main's tests runs (agents/speed-of-tests/system.md, #1310): one read-only `gh run` per command, nothing chained.
const SPEED_AGENT = 'agent speed-of-tests'
const readsRuns = (command: string) => /^\s*gh\s+run\s+(?:list|view|download)(?:\s[^;&|\n`$()<>]*)?$/.test(command)
const REASON = 'tf-worker: no gh and no git push. Commit your work; tf pushes it. To say something, write comment.md next to the state file.'
// A hook fires on every hand-back; a memory rule only when the orchestrator recalls it (#1244).
const PREMISE = "tf: before you file or relay this report, check its premise against Kevin's decisions. Where they conflict, the agent is wrong."

async function tfAgent($: EngineInterface, agentId: string) {
  const agent = (await $.agent.list()).find(({ id }) => id === agentId)
  return agent && (agent.type === 'tf-worker' || TF_AGENT.test(agent.description)) ? agent : undefined
}

export function workerGuard(on: Parameters<Register>[0]) {
  on('tool.check', { tool: 'Bash' }, async ($, e, next) => {
    const agent = e.agentId ? await tfAgent($, e.agentId) : undefined
    if (!agent) { return next(e) }
    const command = String((e.input as { command?: unknown } | undefined)?.command ?? '')
    if (agent.description === QA_AGENT && onSampleRepo(command)) { return next(e) }
    if (agent.description === SPEED_AGENT && readsRuns(command)) { return next(e) }
    return GH.test(command) || PUSH.test(command) ? { decision: 'deny', reason: REASON } : next(e)
  })
}

// Claude Code refuses a second agent.report hook without a matcher (#1260), so register.tsx's one hook calls this.
export async function withPremise($: EngineInterface, e: AgentReportInput, reported: AgentReportResult) {
  if (reported.consumed !== undefined || e.parentAgentId || !(await tfAgent($, e.agentId))) { return reported }
  return { ...reported, text: `${reported.text}\n\n${PREMISE}` }
}
