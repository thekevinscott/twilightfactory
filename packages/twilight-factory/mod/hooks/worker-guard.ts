import type { AgentReportInput, AgentReportResult, EngineInterface, Register } from 'claude-code';

import { onSampleRepo } from '../worker/sample-repo.mjs';
import { isWorkerType } from './worker';

// tf delivers its agents' work, so they may neither run gh nor push. Matched by name as well as type: an agent the
// model starts for an issue is general-purpose, and tf-worker's own hook never runs on it (#1131).
export const TF_AGENT = /^(?:(?:issue|pr) #\d+|agent [\w.-]+)$/;
// Only where gh runs: a commit message or file content may mention it (#1256).
const GH = /(?:^|[;&|\n]|\$\()\s*(?:\w+=\S*\s+)*gh(?:\s|$)/;
const PUSH = /(?:^|[\s;&|(`])git(?:\s+-[cC]\s+\S+|\s+--?[\w-]+(?:=\S+)?)*\s+push(?:\s|$)/;
const TESTS = /(?:^|[;&|\n(`]|\$\()\s*(?:\w+=\S*\s+)*(?:just\s+test|(?:pnpm|pnpx|npx)\s+(?:exec\s+)?(?:vitest|test)|vitest)(?:\s|$)/;
// The pre-commit hook is the only lint check (#1833). Quoted text and heredoc bodies are content, not flags (#1256).
const HEREDOC = /(?<head><<-?\s*(?<quote>["']?)(?<tag>\w+)\k<quote>[^\n]*)\n(?<body>[\s\S]*?)\n\s*\k<tag>\s*(?:\n|$)/g;
const QUOTED = /\\[\s\S]|'[^']*'?|"(?:[^"\\]|\\[\s\S])*"?/g;
const NO_VERIFY = /(?:^|[\s;&|(`])git(?:\s+-[cC]\s+\S+|\s+--?[\w-]+(?:=\S+)?)*\s+commit[^;&|\n)]*?\s(?:--no-verify|-[a-zA-Z]*n[a-zA-Z]*)(?=[\s;&|)]|$)/;
const LEFTHOOK_OFF = /(?:^|[\s;&|(`])LEFTHOOK=(?:0|false)(?=[\s;&|)]|$)/;
const unquoted = (command: string) =>
  command
    .replace(/(?<=LEFTHOOK=)(?<quote>["'])(?<value>0|false)\k<quote>/g, '$<value>')
    .replace(HEREDOC, '$<head>\n')
    .replace(QUOTED, "''");
// Only an unquoted heredoc or a double-quoted string still runs its $(...) or backticks; an escaped \` is text (#2011).
const substitutions = (text: string) => (text.replace(/\\[\s\S]/g, '').match(/\$\([^)]*\)|`[^`]*`/g) ?? []).join(' ');
const quotedText = (token: string) => {
  if (token.startsWith("'")) {
    return "''";
  }
  return token.startsWith('"') ? `"${substitutions(token)}"` : token;
};
const runnable = (command: string) =>
  command
    .replace(HEREDOC, (...match) => {
      const { head, quote, body } = match.at(-1) as Record<string, string>;
      return `${head} ${quote ? '' : substitutions(body ?? '')}\n`;
    })
    .replace(QUOTED, quotedText);
const skipsHook = (command: string) => {
  const ran = unquoted(command);
  return NO_VERIFY.test(ran) || LEFTHOOK_OFF.test(ran);
};
// The QA agent stages situations on the sample repo itself (agents/qa/system.md, #1248); tf's own repo stays off limits.
const QA_AGENT = 'agent qa';
const REASON =
  'tf-worker: no gh and no git push. Commit your work; tf pushes it. To say something on a pull request, write comment.md next to the state file; on an issue, commit a review file.';
// A hook fires on every hand-back; a memory rule only when the orchestrator recalls it (#1244).
const NO_TESTS = 'tf-worker: a subagent runs no tests; only the fixer runs the suite. Leave the spec to the agent that started you.';
const NO_SKIP = 'tf-worker: commit through the pre-commit hook: no --no-verify, -n or LEFTHOOK=0. Fix what it finds instead.';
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

async function refusal($: EngineInterface, found: { agent: Agent; subagent: boolean }, command: string) {
  if (found.subagent && TESTS.test(command)) {
    return NO_TESTS;
  }
  if (skipsHook(command)) {
    return NO_SKIP;
  }
  const ran = runnable(command);
  if (!(GH.test(ran) || PUSH.test(ran))) {
    return;
  }
  const git = async (args: string[]) => {
    const result = await $.process.run(['git', ...args]).catch(() => undefined);
    return result?.exitCode === 0 ? result.stdout : undefined;
  };
  return found.agent.description === QA_AGENT && (await onSampleRepo(command, found.agent.cwd, git)) ? undefined : REASON;
}

export function workerGuard(on: Parameters<Register>[0]) {
  on('tool.check', { tool: 'Bash' }, async ($, e, next) => {
    const found = e.agentId ? await tfAncestry($, e.agentId) : undefined;
    if (!found) {
      return next(e);
    }
    const command = String((e.input as { command?: unknown } | undefined)?.command ?? '');
    const reason = await refusal($, found, command);
    return reason ? { decision: 'deny', reason } : next(e);
  });
}

// Claude Code refuses a second agent.report hook without a matcher (#1260), so register.tsx's one hook calls this.
export async function withPremise($: EngineInterface, e: AgentReportInput, reported: AgentReportResult) {
  if (reported.consumed !== undefined || e.parentAgentId || !(await tfAgent($, e.agentId))) {
    return reported;
  }
  return { ...reported, text: `${reported.text}\n\n${PREMISE}` };
}
