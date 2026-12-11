import type { AgentReportInput, AgentReportResult, EngineInterface, Register, ToolCheckResult } from 'claude-code';

import { addsDependencyIn } from '../worker/adds-dependency.mjs';
import { gitCall, runsGhOrPush, runsTests, skipsHook, walk } from '../worker/runs-gh.mjs';
import { onSampleRepo } from '../worker/sample-repo.mjs';
import { isWorkerType } from './worker';

// tf delivers its agents' work, so they may neither run gh nor push. Matched by name as well as type: an agent the
// model starts for an issue is general-purpose, and tf-worker's own hook never runs on it (#1131).
export const TF_AGENT = /^(?:(?:issue|pr) #\d+|agent [\w.-]+)$/;
// The QA agent stages situations on the sample repo itself (agents/qa/system.md, #1248); tf's own repo stays off limits.
const QA_AGENT = 'agent qa';
const REASON =
  'tf-worker: no gh and no git push. Commit your work; tf pushes it. To say something on a pull request, write comment.md next to the state file; on an issue, commit a review file.';
// A hook fires on every hand-back; a memory rule only when the orchestrator recalls it (#1244).
const NO_TESTS = 'tf-worker: a subagent runs no tests; only the fixer runs the suite. Leave the spec to the agent that started you.';
// The pre-commit hook is the only lint check (#1833).
const NO_SKIP = 'tf-worker: commit through the pre-commit hook: no --no-verify, -n or LEFTHOOK=0. Fix what it finds instead.';
// The main session racing a pr agent on the same worktree left tf a placeholder comment on a resolved pull request (#2515).
// It keeps gh: the orchestrator files issues with it.
const MAIN_NO_PUSH =
  "tf: the main session runs no git push. tf pushes its agents' commits, and a pull request's conflict belongs to the agent tf starts for it.";
const ADD_DEPENDENCY = 'tf: an agent may add dependencies in its own worktree.';
const PREMISE = "tf: before you file or relay this report, check its premise against Kevin's decisions. Where they conflict, the agent is wrong.";

type Agent = Awaited<ReturnType<EngineInterface['agent']['list']>>[number];

const isTfAgent = (agent: Agent) => isWorkerType(agent.type) || TF_AGENT.test(agent.description);

async function tfAgent($: EngineInterface, agentId: string) {
  const agent = (await $.agent.list()).find(({ id }) => id === agentId);
  return agent && isTfAgent(agent) ? agent : undefined;
}

// A tf agent's subagents get its refusals: the guard knows them only by their parent chain (#1645).
async function tfAncestry($: EngineInterface, agentId: string) {
  const agents = new Map((await $.agent.list()).map(agent => [agent.id, agent]));
  const seen = new Set<string>();
  for (let agent = agents.get(agentId); agent && !seen.has(agent.id); agent = agents.get(agent.parentId ?? '')) {
    if (isTfAgent(agent)) {
      return { agent, subagent: agent.id !== agentId };
    }
    seen.add(agent.id);
  }
}

const pushes = (command: string) => walk(command).commands.some(({ words }) => gitCall(words)?.sub === 'push');

async function refusal($: EngineInterface, found: { agent: Agent; subagent: boolean }, command: string) {
  if (found.subagent && runsTests(command)) {
    return NO_TESTS;
  }
  if (skipsHook(command)) {
    return NO_SKIP;
  }
  if (!runsGhOrPush(command)) {
    return;
  }
  const git = async (args: string[]) => {
    const result = await $.process.run(['git', ...args]).catch(() => undefined);
    return result?.exitCode === 0 ? result.stdout : undefined;
  };
  return found.agent.description === QA_AGENT && (await onSampleRepo(command, found.agent.cwd, git)) ? undefined : REASON;
}

// An agent adds the package its issue calls for rather than hand-rolling it; nothing else allowed the #2535 agent's (#2704).
// A deny rule in settings still stands.
const addDependency = (verdict: ToolCheckResult): ToolCheckResult =>
  verdict.decision === 'deny' && verdict.rule ? verdict : { decision: 'allow', reason: ADD_DEPENDENCY };

export function workerGuard(on: Parameters<Register>[0]) {
  on('tool.check', { tool: 'Bash' }, async ($, e, next) => {
    const command = String((e.input as { command?: unknown } | undefined)?.command ?? '');
    if (!e.agentId) {
      return pushes(command) ? { decision: 'deny', reason: MAIN_NO_PUSH } : next(e);
    }
    const found = await tfAncestry($, e.agentId);
    if (!found) {
      return next(e);
    }
    const reason = await refusal($, found, command);
    if (reason) {
      return { decision: 'deny', reason };
    }
    return addsDependencyIn(command, found.agent.cwd) ? addDependency(await next(e)) : next(e);
  });
}

// Claude Code refuses a second agent.report hook without a matcher (#1260), so register.tsx's one hook calls this.
export async function withPremise($: EngineInterface, e: AgentReportInput, reported: AgentReportResult) {
  if (reported.consumed !== undefined || e.parentAgentId || !(await tfAgent($, e.agentId))) {
    return reported;
  }
  return { ...reported, text: `${reported.text}\n\n${PREMISE}` };
}
