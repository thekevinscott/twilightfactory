import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import * as gh from 'twilight-gh';
import type { AgentKind } from './agent-requests.js';
import { agentWorktree, issueBranch } from './agent-worktree.js';
import { loadConfig } from './config.js';
import { failedJobsSection } from './failed-jobs.js';
import type { GitHub } from './implementors/action.js';
import { ISSUE_STATE_FILE } from './implementors/issue.js';
import { PULL_REQUEST_STATE_FILE } from './implementors/pull-request.js';
import { issueAgentPrompt } from './issue-agent-prompt.js';
import { pullRequestAgentPrompt } from './pull-request-agent.js';
import { scheduledAgentPrompt } from './scheduled-agents.js';
import { trainCulprits } from './train.js';

export const FAILED_RUN_LOG = path.join(path.dirname(PULL_REQUEST_STATE_FILE), 'failed-run.log');

// The parsed failures can miss some, and the agent may not read the run itself (#1721), so it gets each failed job's
// whole log from its failed step on. A failed download only costs the file.
const writeFailedRunLog = async (github: GitHub, repo: string, run: gh.Run, worktree: string) => {
  const log = await gh.failedRunLogs(github, repo, run.id, { lines: Number.POSITIVE_INFINITY }).catch(() => undefined);
  if (log === undefined) {
    return [];
  }
  const file = path.join(worktree, FAILED_RUN_LOG);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, log);
  return [`Every failed job's log, from its failed step on, is in \`${FAILED_RUN_LOG}\`. Read each failing spec's error there before you change code.`];
};

// A run-ci PR's own failed tests run (#893), with its failed jobs.
const failedRunText = async (github: GitHub, repo: string, run: gh.Run, worktree?: string) =>
  [
    `${gh.WORKFLOW} run ${run.id} failed at ${run.headSha}: ${run.url}`,
    `Conclusion: ${run.conclusion}`,
    ...(worktree === undefined ? [] : await writeFailedRunLog(github, repo, run, worktree)),
    ...(await failedJobsSection(github, repo, run.id)),
  ].join('\n\n');

// Under merge = "train", the failed train run that names this pull request its culprit (#1856).
const culpritRun = async (github: GitHub, repo: string, number: number, cwd: string | undefined): Promise<gh.Run | undefined> => {
  if (cwd === undefined || (await loadConfig(cwd).catch(() => undefined))?.merge !== 'train') {
    return;
  }
  return (await trainCulprits({ cwd, github, repo })).get(number);
};

const pullRequestPrompt = async (github: GitHub, repo: string, number: number, cwd?: string) => {
  const { failedRun, harnessRefusal, comments, ...pr } = await gh.pullRequestThread(github, repo, number);
  const worktree = cwd === undefined ? undefined : await agentWorktree(cwd, pr.head);
  const trainRun = failedRun ? undefined : await culpritRun(github, repo, number, cwd);
  const run = failedRun ?? trainRun;
  const failed = run ? await failedRunText(github, repo, run, worktree) : undefined;
  return { head: pr.head, prompt: pullRequestAgentPrompt(pr, comments, failed, trainRun !== undefined, harnessRefusal) };
};

// The reason tf's last push of the agent's commits was refused, which DELIVER keeps in the state file (#1271).
const refusedSection = async (cwd: string, branch: string, stateFile: string) => {
  const file = path.join(await agentWorktree(cwd, branch), stateFile);
  const refused = await readFile(file, 'utf8').then(
    text => (JSON.parse(text) as { refused?: string }).refused,
    () => undefined,
  );
  return refused
    ? ['', '', "tf's push of your commits was refused. Fix your commits so it goes through; don't rewrite any already on origin:", '', refused].join('\n')
    : '';
};

// The task of the subagent a start request asks for (agent-requests.ts). With `cwd`, the checkout, it also carries why
// tf's last push was refused, and writes a run-ci PR's failed run log into its worktree. A scheduled agent's comes from
// its folder in agents/, read from the checkout tf runs in.
export const agentPrompt = async (github: GitHub, repo: string, kind: AgentKind | 'agent', target: number | string, cwd?: string) => {
  if (kind === 'agent') {
    return scheduledAgentPrompt(process.cwd(), String(target));
  }
  const number = Number(target);
  const { prompt, head } =
    kind === 'issue' ? { prompt: await issueAgentPrompt(github, repo, number), head: issueBranch(number) } : await pullRequestPrompt(github, repo, number, cwd);
  if (cwd === undefined) {
    return prompt;
  }
  return prompt + (await refusedSection(cwd, head, kind === 'issue' ? ISSUE_STATE_FILE : PULL_REQUEST_STATE_FILE));
};
