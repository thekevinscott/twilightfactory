import type { Register } from 'claude-code'

// tf delivers its agents' work, so they may neither run gh nor push. Matched by name as well as type: an agent the
// model starts for an issue is general-purpose, and tf-worker's own hook never runs on it (#1131).
const TF_AGENT = /^(?:issue|pr) #\d+$/
const GH = /(?:^|[\s;&|(`])gh(?:\s|$)/
const PUSH = /(?:^|[\s;&|(`])git(?:\s+-[cC]\s+\S+|\s+--?[\w-]+(?:=\S+)?)*\s+push(?:\s|$)/
// The QA agent stages situations on the sample repo itself (agents/qa/system.md, #1248); tf's own repo stays off limits.
const QA_AGENT = 'agent qa'
const onSampleRepo = (command: string) => command.includes('sample-repo') && !command.includes('thekevinscott/twilightfactory')
const REASON = 'tf-worker: no gh and no git push. Commit your work; tf pushes it. To say something, write comment.md next to the state file.'

export function workerGuard(on: Parameters<Register>[0]) {
  on('tool.check', { tool: 'Bash' }, async ($, e, next) => {
    if (!e.agentId) { return next(e) }
    const agent = (await $.agent.list()).find(({ id }) => id === e.agentId)
    if (!(agent && (agent.type === 'tf-worker' || TF_AGENT.test(agent.description)))) { return next(e) }
    const command = String((e.input as { command?: unknown } | undefined)?.command ?? '')
    if (agent.description === QA_AGENT && onSampleRepo(command)) { return next(e) }
    return GH.test(command) || PUSH.test(command) ? { decision: 'deny', reason: REASON } : next(e)
  })
}
