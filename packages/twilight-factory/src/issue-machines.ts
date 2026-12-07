import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { setImmediate as settle } from "node:timers/promises";
import type { AgentStateFile } from "twilight-agent-machine";
import * as gh from "twilight-gh";
import { type IssueInput, type IssueInputs, type IssueState, issueMachine, issueState } from "twilight-issue-machine";
import type { Launch } from "./agent-requests.js";
import { agentTable } from "./agent-table.js";
import { agentWorktree, branchIssue, issueBranch } from "./agent-worktree.js";
import { entity } from "./entity.js";
import { type GitHub, nothing } from "./implementors/action.js";
import { agentStep, COMPLETE_LABEL, targetLastChange } from "./implementors/agent.js";
import { ISSUE_STATE_FILE, issueAgent, issueImplementor } from "./implementors/issue.js";
import { readSetting } from "./settings.js";

export interface IssueMachinesOptions {
  events: Pick<gh.GH, "on">;
  github: GitHub;
  repo: string;
  cwd: string;
  // Starts the issue's agent: requestAgent. The mod builds its prompt with issueAgentPrompt (`tf prompt`).
  launch: (issue: number) => Launch;
  // Stops it (AgentRequests.stop). Without it, STOP_AGENT only marks the state file.
  stop?: (issue: number) => void;
  onError: (error: unknown) => void;
}

const split = (repo: string) => {
  const [owner = "", name = ""] = repo.split("/");
  return { owner, repo: name };
};

// The tf-worker agent has no GitHub access (.claude/agents/tf-worker.md), so its task carries the issue and its comments.
export const issueAgentPrompt = async (github: GitHub, repo: string, issue: number) => {
  const [{ data }, { data: comments }] = await Promise.all([
    github.rest.issues.get({ ...split(repo), issue_number: issue }),
    github.rest.issues.listComments({ ...split(repo), issue_number: issue, per_page: 100 }),
  ]);
  const thread = (list: typeof comments) => list.map(({ body, created_at }) => [`--- ${created_at}`, body ?? ""].join("\n")).join("\n\n") || "(none)";
  // A fresh attempt after Kevin closed a PR unmerged starts from what he said there (#1115).
  const closed = await gh.issuePullRequests(github, repo, issue, { closed: true }).then(pulls => pulls.filter(pr => pr.closed && !pr.merged), () => []);
  const rejected = await Promise.all(
    closed.map(async pr => {
      const { data: prComments } = await github.rest.issues.listComments({ ...split(repo), issue_number: pr.number, per_page: 100 });
      return [`--- ${pr.url}`, "", "Its comments, oldest first:", "", thread(prComments)].join("\n");
    }),
  );
  const rejections = rejected.length === 0 ? [] : [
    "",
    "These pull requests for the issue were closed without merging. Their commits are not on your branch and must not come back; take what was said on them into account:",
    "",
    ...rejected,
  ];
  return [
    `Work on issue #${issue}: ${data.title} (https://github.com/${repo}/issues/${issue})`,
    "",
    `You are in the issue's worktree, on branch \`${issueBranch(issue)}\`. Commit your work there; tf pushes it and opens the pull request.`,
    `If \`origin/${issueBranch(issue)}\` exists, run \`git fetch origin\` and merge it in first: \`git merge origin/${issueBranch(issue)}\`. Resolve any conflict so both sides keep their changes.`,
    "Nobody will answer a question. When you hit one, decide yourself: pick the simplest choice that fits, and commit. Mark the decision with a `<FLAG:N>` marker from AGENTS.md (0 most important to 4 least) in the commit message or the code, with one line on why.",
    `Write to \`${path.join(path.dirname(ISSUE_STATE_FILE), "comment.md")}\` only when there is nothing to change, and finish without committing. tf posts it on the issue.`,
    "Give your first commit message a body of one or two plain sentences on what changed and why, without restating the title. tf opens the pull request's body with it.",
    "Decisions: before you finish, check your change against Kevin's decisions: the issue, the AGENTS.md rules and the machine READMEs. Your hand-back and your first commit's body, before `Red:`, each need a `Decisions:` section that names every decision the change touches and says whether it keeps or overrides it. An override needs `<FLAG:0>` with one line on why. When it touches none, write `None`.",
    "Red/green: your first commit holds only the new or changed spec. Run only that spec, watch it fail on its assertion (not a setup or import error), and end that commit's body with a `Red:` section that names the spec and quotes the failure. Commit the fix after it, and don't run the spec again: the hourly run on main is the green check. For work with no behaviour to test, say why in one line under `Red:` instead.",
    "",
    "The issue:",
    "",
    data.body ?? "",
    "",
    "Its comments, oldest first:",
    "",
    thread(comments),
    ...rejections,
  ].join("\n");
};

// One machine input, fed by pushes.
const channel = <T>() => {
  const queued: T[] = [];
  let waiting: ((result: IteratorResult<T, undefined>) => void) | undefined;
  let ended = false;
  const done = { value: undefined, done: true } as const;
  const end = () => {
    ended = true;
    waiting?.(done);
    waiting = undefined;
  };
  const values: AsyncIterableIterator<T> = {
    [Symbol.asyncIterator]: () => values,
    next: () => {
      if (queued.length > 0) { return Promise.resolve({ value: queued.shift() as T, done: false }); }
      if (ended) { return Promise.resolve(done); }
      return new Promise(resolve => { waiting = resolve; });
    },
    return: () => {
      end();
      return Promise.resolve(done);
    },
  };
  const push = (value: T) => {
    if (!waiting) {
      queued.push(value);
      return;
    }
    const resolve = waiting;
    waiting = undefined;
    resolve({ value, done: false });
  };
  return { values, push, end };
};

type Channels = { [K in keyof IssueInput]: ReturnType<typeof channel<IssueInput[K]>> };

interface Tracked {
  inputs: Channels;
  state: IssueState | undefined;
  issue: gh.Issue | undefined;
  comments: { body: string; createdAt: string }[];
  // Read from GitHub once, so comments made while tf was down count; events add the rest.
  commentsRead: boolean;
  run: () => Promise<void>;
}

const agentStateOf = (file: string) =>
  readFile(file, "utf8").then(text => (JSON.parse(text) as AgentStateFile).state as string, () => undefined);

// tf's side of the issue machine: one machine per issue, its inputs from GitHub's events and the issue's worktree.
// A new state runs its action; so does `tick`, which stands for the worktree and the agent's process, which no event
// reaches.
export const issueMachines = ({ events, github, repo, cwd, launch, stop: stopAgent = () => undefined, onError }: IssueMachinesOptions) => {
  const tracked = new Map<number, Tracked>();
  const epicOf = new Map<number, number>();
  // Read once per tick, shared by every issue.
  const readAutoPickup = () => readSetting(cwd, "auto-pickup", false).then(on => on === true, () => false);
  let autoPickup = readAutoPickup();

  // The issue as GitHub has it now, ahead of the next poll: a start must still be the issue machine's AGENT (#1358).
  const wanted = (number: number, entry: Tracked) => async () => {
    const { data } = await github.rest.issues.get({ ...split(repo), issue_number: number });
    const fresh = data.labels?.map(label => (typeof label === "string" ? label : (label.name ?? ""))) ?? entry.issue?.labels ?? [];
    if (entry.issue) {
      entry.issue = { ...entry.issue, labels: fresh };
      entry.inputs.labels.push(fresh);
    }
    const issue = data.state === "closed" ? "closed" : "open";
    return issueState({ issue, labels: fresh, subIssues: { total: 0, open: 0 }, worktree: true, agentState: undefined, autoPickup: await autoPickup }) === "AGENT";
  };

  const agent = (number: number, entry: Tracked) => async () => {
    if (entry.issue === undefined) { return; }
    if (!entry.commentsRead) {
      entry.comments = [...(await gh.datedIssueComments(github, repo, number)), ...entry.comments];
      entry.commentsRead = true;
    }
    const { title, labels } = entry.issue;
    const target = { ...issueAgent({ github, repo, cwd, issue: { number, title, labels }, launch: launch(number) }), wanted: wanted(number, entry) };
    const state = await agentStep(target, { labels, lastChange: targetLastChange(entry.comments) });
    // tf's own label change, until GitHub's next poll reports it; without it the next tick would comment again. Applied
    // to the labels as they are now, so a claim removed during the action stays removed (#1311).
    const now = entry.issue?.labels.filter(label => label !== COMPLETE_LABEL) ?? [];
    const own = { COMMENT: [...now, COMPLETE_LABEL], START_AGENT: now }[state as string];
    if (own && entry.issue) {
      entry.issue = { ...entry.issue, labels: own };
      entry.inputs.labels.push(own);
    }
  };

  const step = async (number: number, entry: Tracked) => {
    const dir = await agentWorktree(cwd, issueBranch(number));
    const stateFile = path.join(dir, ISSUE_STATE_FILE);
    entry.inputs.worktree.push(existsSync(dir));
    entry.inputs.agentState.push(await agentStateOf(stateFile));
    entry.inputs.autoPickup.push(await autoPickup);
    // Lets the machine take the pushes before the state is read.
    await settle();
    if (entry.state === undefined) { return; }
    const actions = issueImplementor({
      github,
      repo,
      cwd,
      issue: number,
      agent: entry.state === "AGENT" ? agent(number, entry) : nothing,
      stopAgent: () => stopAgent(number),
    });
    await actions[entry.state]();
  };

  // Runs the issue's machine once its agent's state file says complete. Without the table, the tick still delivers.
  let stopEnds: (() => void) | undefined;
  let stopped = false;
  const rerun = (number: number) => tracked.get(number)?.run().catch(onError);
  agentTable(cwd).then(({ onEnd }) => {
    if (stopped) { return; }
    stopEnds = onEnd(({ worktree, kind }) => {
      const number = branchIssue(worktree);
      if (kind === "agent" && number) { void rerun(number); }
    });
  }, () => undefined);

  // After the event queue drains, so an epic's sub-issues land before its first run.
  const kick = (entry: Tracked) => {
    setImmediate(() => void entry.run().catch(onError));
  };

  const track = (number: number) => {
    const known = tracked.get(number);
    if (known) { return known; }
    const inputs: Channels = { issue: channel(), labels: channel(), subIssues: channel(), worktree: channel(), agentState: channel(), autoPickup: channel() };
    const entry: Tracked = { inputs, state: undefined, issue: undefined, comments: [], commentsRead: false, run: async () => undefined };
    entry.run = entity(() => step(number, entry));
    // Only an epic's sub-issues fire events.
    inputs.subIssues.push({ total: 0, open: 0 });
    tracked.set(number, entry);
    const values: IssueInputs = {
      issue: inputs.issue.values,
      labels: inputs.labels.values,
      subIssues: inputs.subIssues.values,
      worktree: inputs.worktree.values,
      agentState: inputs.agentState.values,
      autoPickup: inputs.autoPickup.values,
    };
    void (async () => {
      for await (const state of issueMachine(values)) {
        if (state === entry.state) { continue; }
        entry.state = state;
        kick(entry);
      }
    })().catch(onError);
    kick(entry);
    return entry;
  };

  const stops = [
    events.on("issues", ({ data }) => {
      const entry = track(data.number);
      entry.issue = data;
      entry.inputs.issue.push(data.state);
      entry.inputs.labels.push(data.labels);
    }),
    events.on("sub_issues", ({ type, data }) => {
      if (type !== "sub_issues.sub_issue_removed") {
        epicOf.set(data.sub, data.parent);
      } else if (epicOf.get(data.sub) === data.parent) {
        epicOf.delete(data.sub);
      }
      track(data.parent).inputs.subIssues.push(data.subIssues);
    }),
    events.on("issue_comment.created", ({ data }) => {
      tracked.get(data.issue)?.comments.push(data);
    }),
  ];

  return {
    // Its parent epic is open and labeled claim. #1130 feeds it to the issue machine.
    epicClaimed: (number: number) => {
      const parent = epicOf.get(number);
      const epic = parent === undefined ? undefined : tracked.get(parent)?.issue;
      return epic?.state === "open" && epic.labels.includes("claim");
    },
    tick: () => {
      autoPickup = readAutoPickup();
      return Promise.all([...tracked.values()].map(entry => entry.run().catch(onError))).then(() => undefined);
    },
    stop: () => {
      stopped = true;
      stopEnds?.();
      for (const stop of stops) { stop(); }
      for (const { inputs } of tracked.values()) {
        for (const input of Object.values(inputs)) { input.end(); }
      }
      tracked.clear();
      epicOf.clear();
    },
  };
};
