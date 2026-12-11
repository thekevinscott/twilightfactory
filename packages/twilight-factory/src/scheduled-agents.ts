import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import * as gh from 'twilight-gh';
import { latestFire, nextFire, type ScheduledState, type ScheduledStateFile, scheduledState } from 'twilight-scheduled-machine';
import type { Launch } from './agent-requests.js';
import { agentWorktree, ensureWorktree, scheduledBranch } from './agent-worktree.js';
import { database } from './dirsql.js';
import { storeTimedOut } from './run-annotations.js';
import { type GitHub, git, pushed } from './implementors/action.js';
import { type AgentTarget, agentStep } from './implementors/agent.js';
import { storedJobLogs } from './job-logs.js';
import type { Input } from './current-state.js';
import { decided } from './machine-states.js';
import { writeMergedBrief } from './merged-brief.js';
import { dispatchAction, dispatchInput, dispatchInputs } from './scheduled-dispatch.js';
import { fileReportedIssues, REPORTED_ISSUES_DIR } from './reported-issues.js';

// An agent in agents/<name>/ that tf starts on its cron (packages/state-machines/scheduled/README.md).
export interface ScheduledAgent {
  name: string;
  cron: string;
  label: string;
  // How many of main's tests runs tf fetches into the worktree for the agent, which has no gh (#1395).
  runs?: number | undefined;
  // The workflow those runs come from, when not tests.yml (#1682).
  workflow?: string | undefined;
  // Fetch the runs from train and the other trains instead of main, as nothing runs on main under trains (#2087).
  trains?: true | undefined;
  // Runs while main's tests are failing; by default its fire waits until main is green (#1625).
  runWhileFailing?: true | undefined;
  // A brief of what merged into main since the last run, in .state/merged/ (#1925).
  merged?: true | undefined;
  // The model its subagent runs on, whatever the other agents use (#1925).
  model?: string | undefined;
  // Off until Kevin turns it on: its cron starts no run, though a run asked for now still starts (#2347).
  active?: false | undefined;
  dispatch?: Record<string, string> | undefined;
}

export const SCHEDULED_STATE_FILE = '.state/scheduled/agent.json';
export const RUNS_DIR = '.state/runs';

const readJson = <T>(file: string) =>
  readFile(file, 'utf8').then(
    text => JSON.parse(text) as T,
    () => undefined,
  );

export const scheduledAgents = async (cwd: string): Promise<ScheduledAgent[]> => {
  const rows = await database(cwd).query(
    'SELECT name, cron, label, runs, workflow, trains, while_failing, merged, model, active, dispatch FROM scheduled WHERE disabled = 0 ORDER BY name',
  );
  return rows.map(row => ({
    name: String(row.name),
    cron: String(row.cron),
    label: String(row.label),
    runs: typeof row.runs === 'number' ? row.runs : undefined,
    workflow: typeof row.workflow === 'string' ? row.workflow : undefined,
    trains: row.trains === 1 ? true : undefined,
    runWhileFailing: row.while_failing === 1 ? true : undefined,
    merged: row.merged === 1 ? true : undefined,
    model: typeof row.model === 'string' ? row.model : undefined,
    active: row.active === 0 ? false : undefined,
    dispatch: dispatchInputs(row.dispatch),
  }));
};

// The tf-worker agent has no GitHub access, so it reports through its commits and .state/issues/.
export const scheduledAgentPrompt = async (cwd: string, name: string) => {
  const [row] = await database(cwd).query('SELECT label FROM scheduled WHERE name = ?', [name]);
  const brief = await readFile(path.join(cwd, 'agents', name, 'system.md'), 'utf8');
  return [
    `You are the scheduled agent \`${name}\`. tf starts you as \`agents/${name}/agent.json\` says.`,
    '',
    `You are in your own worktree, on branch \`${scheduledBranch(name)}\`, fresh from main. Commit what you change there; tf pushes it and opens a pull request with auto-merge on.`,
    `To report something you can't fix, write one markdown file per finding under \`${REPORTED_ISSUES_DIR}/\` in this worktree: the title on its first line, the body after. Once you finish, tf files each as an issue labeled \`${row?.label ?? name}\`. Never call GitHub yourself.`,
    `You have a notes folder, \`agents/${name}/notes/\`, to use if you want: a long-running log of ideas, what broke before and what fixed it, in any form. Whatever you write there is committed with your work.`,
    'When all is well, commit nothing and write nothing, unless you choose to update your notes.',
    '',
    `Your brief, from \`agents/${name}/system.md\`:`,
    '',
    brief.trim(),
  ].join('\n');
};

export interface ScheduledContext {
  github: GitHub;
  repo: string;
  cwd: string;
  // Starts the agent's run: requestAgent with `agent <name>`, on agent.json's model when it names one.
  launch: (name: string, model?: string) => Launch;
  // gh's issue-to-PR map, which reads again only after a pull request event (#1468).
  pullRequests: Pick<gh.IssuePullRequestMap, 'branch' | 'refresh'>;
  // Whether main's tests are failing (#1625).
  failing: () => Promise<boolean>;
  // The loop's inputs from gh's events, which a dispatching agent's runs come from (#2652).
  first: Input;
}

const reportsLeft = async (dir: string) => (await readdir(path.join(dir, REPORTED_ISSUES_DIR)).catch(() => [] as string[])).some(name => name.endsWith('.md'));

const ahead = (dir: string) => git(dir, 'rev-list', '--count', 'origin/main..HEAD').then(Number, () => 0);

// The pull requests from this run's commits.
const runPulls = async ({ pullRequests }: ScheduledContext, dir: string, branch: string) => {
  const head = await git(dir, 'rev-parse', 'HEAD');
  return (await pullRequests.branch(branch)).filter(pr => pr.headSha === head);
};

// A run is going until it is complete, its commits' pull request has merged or closed, and its reports are filed.
const running = async (context: ScheduledContext, dir: string, branch: string, state: ScheduledStateFile | undefined) => {
  if (state === undefined) {
    return false;
  }
  if (state.state !== 'complete' || (await reportsLeft(dir))) {
    return true;
  }
  if ((await ahead(dir)) === 0) {
    return false;
  }
  const pulls = await runPulls(context, dir, branch);
  return pulls.length === 0 || pulls.some(pr => !pr.closed);
};

// runs.json lists the runs, newest first; <id>/jobs.json each run's jobs, and <id>/<job id>.log each job's log.
const fetchRuns = async ({ github, repo, cwd }: ScheduledContext, dir: string, { runs: count = 0, workflow, trains }: ScheduledAgent) => {
  const log = storedJobLogs(cwd, github, repo);
  const root = path.join(dir, RUNS_DIR);
  await rm(root, { recursive: true, force: true });
  await mkdir(root, { recursive: true });
  const timedOut = storeTimedOut(cwd);
  const runs = trains ? await gh.trainRuns(github, repo, count, workflow, timedOut) : await gh.recentRuns(github, repo, count, workflow, timedOut);
  for (const run of runs) {
    const jobs = await gh.runJobs(github, repo, run.id);
    await mkdir(path.join(root, String(run.id)), { recursive: true });
    await writeFile(path.join(root, String(run.id), 'jobs.json'), `${JSON.stringify(jobs, null, 2)}\n`);
    for (const job of jobs) {
      await writeFile(path.join(root, String(run.id), `${job.id}.log`), await log(job.id).catch(() => ''));
    }
  }
  await writeFile(path.join(root, 'runs.json'), `${JSON.stringify(runs, null, 2)}\n`);
};

const DAY_AND_AN_HOUR_MS = 25 * 60 * 60_000;

// `last` is the fire the previous run answered; with none, the brief covers the day before this fire.
const newRun = async (context: ScheduledContext, agent: ScheduledAgent, dir: string, branch: string, due: string, last: string | undefined, run?: number) => {
  const { cwd } = context;
  await git(cwd, 'fetch', '-q', 'origin', 'main').catch(() => undefined);
  await ensureWorktree(cwd, dir, branch, 'main');
  await git(dir, 'checkout', '-q', '-f', '-B', branch, 'origin/main');
  await git(dir, 'clean', '-q', '-fd');
  await mkdir(path.join(dir, path.dirname(SCHEDULED_STATE_FILE)), { recursive: true });
  await writeFile(path.join(dir, '.state', '.gitignore'), '*\n');
  // Before the state file, so a failed fetch leaves it as it was and the next tick tries the new run again.
  if (agent.runs) {
    await fetchRuns(context, dir, agent);
  }
  if (agent.merged) {
    await writeMergedBrief(context.github, context.repo, dir, last ?? new Date(Date.parse(due) - DAY_AND_AN_HOUR_MS).toISOString());
  }
  await writeFile(path.join(dir, SCHEDULED_STATE_FILE), `${JSON.stringify({ state: 'not-started', tries: 0, due, run })}\n`);
};

const reportedRun = (agent: ScheduledAgent, due: string | undefined) => `the scheduled agent \`${agent.name}\`, on its run due ${due ?? 'now'}`;

// Each run starts from main, so the branch holds only this run's commits and a force push drops the last run's.
const deliver = (context: ScheduledContext, agent: ScheduledAgent, branch: string, due: string | undefined) => async (dir: string) => {
  const { github, repo, pullRequests } = context;
  await git(dir, 'push', '-q', '--force', 'origin', `HEAD:refs/heads/${branch}`);
  // No event reports a push, nor at once the pull request opened below.
  pullRequests.refresh();
  const open = (await pullRequests.branch(branch)).some(pr => !pr.closed);
  if (!open) {
    const [first = 'HEAD'] = (await git(dir, 'rev-list', '--reverse', 'origin/main..HEAD')).split('\n');
    const title = (await git(dir, 'log', '-1', '--format=%s', first)) || branch;
    const body = await git(dir, 'log', '-1', '--format=%b', first);
    const footer = `From ${reportedRun(agent, due)} (agents/${agent.name}/).`;
    const url = await gh.createPullRequest(github, repo, { head: branch, base: 'main', title, body: [body.trim(), footer].filter(Boolean).join('\n\n') });
    await gh.autoMerge(github, repo, Number(url.split('/').at(-1)));
    pullRequests.refresh();
  }
};

export const scheduledTarget = (context: ScheduledContext, agent: ScheduledAgent, due: string | undefined): AgentTarget => {
  const branch = scheduledBranch(agent.name);
  return {
    github: context.github,
    repo: context.repo,
    cwd: context.cwd,
    number: undefined,
    branch,
    from: 'main',
    stateFile: SCHEDULED_STATE_FILE,
    launch: context.launch(agent.name, agent.model),
    deliver: deliver(context, agent, branch, due),
    delivered: async dir => (await pushed(dir, branch)) && (await runPulls(context, dir, branch)).length > 0,
    keepStateFile: true,
    comment: dir => fileReportedIssues(context.github, context.repo, dir, { label: agent.label, run: reportedRun(agent, due) }),
  };
};

// One tick of the scheduled machine for one agent, then its action. Resolves with the state it acted on.
export const scheduledStep = async (context: ScheduledContext, agent: ScheduledAgent, now: number): Promise<ScheduledState> => {
  const branch = scheduledBranch(agent.name);
  const dir = await agentWorktree(context.cwd, branch);
  const stateFile = await readJson<ScheduledStateFile>(path.join(dir, SCHEDULED_STATE_FILE));
  const isRunning = await running(context, dir, branch, stateFile);
  const failing = !(isRunning || agent.runWhileFailing) && (await context.failing());
  const dispatch = agent.dispatch && !isRunning ? await dispatchInput(context, agent, stateFile, now) : undefined;
  const input = {
    dispatch,
    cron: agent.cron,
    running: isRunning,
    due: stateFile?.due,
    now,
    failing,
    runWhileFailing: agent.runWhileFailing === true,
    active: agent.active !== false,
    requested: stateFile !== undefined && stateFile.due === undefined,
  };
  const state = scheduledState(input);
  decided('scheduled', agent.name, state, input);
  if (dispatch) {
    await dispatchAction(context, agent, state, { dir, branch, file: SCHEDULED_STATE_FILE }, stateFile, dispatch, now);
  }
  if (state === 'NEW_RUN') {
    const due = dispatch ? (stateFile?.due ?? new Date(now).toISOString()) : latestFire(agent.cron, now);
    await newRun(context, agent, dir, branch, due, stateFile?.due, dispatch?.latest?.id);
  }
  if (state !== 'AGENT') {
    return state;
  }
  const target = scheduledTarget(context, agent, stateFile?.due);
  await agentStep(target, { lastChange: undefined });
  // The agent machine comments only for a run with no commits, so a run with both files its reports here.
  if (stateFile?.state === 'complete' && (await ahead(dir)) > 0) {
    await target.comment?.(dir);
  }
  return state;
};

// Every agent in agents/, each on its own; one that fails leaves the others to run.
export const tickScheduledAgents = async (context: ScheduledContext, onError: (error: unknown) => void) => {
  const agents = await scheduledAgents(context.cwd);
  await Promise.all(agents.map(agent => scheduledStep(context, agent, Date.now()).catch(onError)));
};

// One row of the robot button's list.
export interface ListedScheduledAgent {
  name: string;
  cron: string;
  // The cron's next fire, as the robot button lists it; undefined for a cron that doesn't parse.
  next?: string;
  // The fire before it, so the list's clock counts down the time between them (#2952).
  last?: string;
  // An inactive agent's cron starts nothing, so the list shows it as off (#2347).
  active: boolean;
}

const fire = (find: (cron: string, now: number) => string, cron: string, now: number) => {
  try {
    return find(cron, now) || undefined;
  } catch {
    // A cron that doesn't parse has no fire to show.
  }
};

export const listScheduledAgents = async (root: string, now = Date.now()): Promise<ListedScheduledAgent[]> => {
  const rows = await database(root).query('SELECT name, cron, active FROM scheduled WHERE disabled = 0 ORDER BY name');
  return rows.map(row => {
    const [name, cron] = [String(row.name), String(row.cron)];
    const [next, last] = cron ? [fire(nextFire, cron, now), fire(latestFire, cron, now)] : [];
    return { name, cron, next, last, active: row.active !== 0 };
  });
};

// Run now, as the robot popover's confirm does (#1253): the scheduled machine starts a run when the state file has no
// `due`, an inactive agent's included (#2347). An agent that never ran gets its worktree and such a state file, as it is
// due already only while active. The review site's pane asks for it (#2108).
export const requestScheduledRun = async (root: string, name: string) => {
  const [known] = await database(root).query('SELECT name FROM scheduled WHERE name = ? AND disabled = 0', [name]);
  if (known === undefined) {
    return { queued: false, message: `${name} is not a scheduled agent` };
  }
  const dir = await agentWorktree(root, scheduledBranch(name));
  const file = path.join(dir, SCHEDULED_STATE_FILE);
  const text = await readFile(file, 'utf8').catch(() => '');
  if (text) {
    const { due: _, ...state } = JSON.parse(text) as ScheduledStateFile;
    if (state.state !== 'complete') {
      return { queued: false, message: `${name} is already running` };
    }
    await writeFile(file, `${JSON.stringify(state)}\n`);
  } else {
    await ensureWorktree(root, dir, scheduledBranch(name), 'main');
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(path.join(dir, '.state', '.gitignore'), '*\n');
    await writeFile(file, `${JSON.stringify({ state: 'complete', tries: 0 })}\n`);
  }
  return { queued: true, message: `${name} runs on tf's next tick` };
};
