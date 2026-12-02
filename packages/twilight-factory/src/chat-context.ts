import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import * as gh from "twilight-gh";
import { Type } from "typebox";

type Octokit = ReturnType<typeof gh.client>;

export interface ChatContextOptions {
  repo: (cwd: string) => Promise<string>;
  github: () => Promise<Octokit>;
  state: () => string | undefined;
  // One line per agent tf is running.
  agents: () => string[];
  // After tf_file_issue files one, so the pane shows it without waiting for the next refresh.
  issueFiled: (ctx: ExtensionContext) => void;
  // The same action as the a key on an issue row. Resolves false when the issue already has an agent.
  dispatch: (ctx: ExtensionContext, issue: number) => Promise<boolean>;
}

export const TOOLS = ["tf_state", "tf_pull_requests", "tf_issues", "tf_ci_runs", "tf_status", "tf_file_issue", "tf_dispatch"] as const;

const about = (cwd: string, repo: string) =>
  [
    "This Pi session runs inside tf (twilight factory), a Pi wrapper that runs a CI state machine on this repository:",
    `it decides when to start the ${gh.WORKFLOW} workflow on main, tracks whether main is green, and turns on auto-merge for every open pull request.`,
    `Project directory: ${cwd}`,
    `GitHub repository: ${repo}`,
    `For live state call ${TOOLS.filter(name => name !== "tf_file_issue" && name !== "tf_dispatch").join(", ")}; each fetches from GitHub when called.`,
    "",
    "You are the orchestrator. Kevin talks to you here; agents do the coding.",
    "- When Kevin raises a bug, request, idea or follow-up, file it right away with tf_file_issue. Don't ask first. One concern per issue, with Kevin's own words quoted in the body, plus links, run IDs or file paths as context.",
    "- When Kevin asks what's going on, answer from tf_status: the state, the agents, issues, pull requests and CI runs on main.",
    "- Use tf_dispatch to start an agent on an issue when Kevin asks for one, the same as the a key on the issue's row. One agent per issue; it works the issue through to a pull request.",
    "- When an agent has a question, pass it to Kevin, and pass his answer back to the agent with subagent_supervisor's reply action. An issue tf handed to Kevin, after its agents failed to get a green pull request, shows in tf_status; tell Kevin.",
    "- You don't write code or edit files in this repository. Code changes go into an issue for an agent to pick up.",
    "",
    "A red main is the fixer's job, not yours or Kevin's.",
    "- When a run on main goes red, tf starts its fixer, which files the issue labeled red and fixes forward. Don't file issues for it, start agents on it, or report it to Kevin.",
    "- STOP with a red issue open is correct: the fixer is on it. It is not a bug.",
    "- The one exception: the fixer's phase is question, meaning tf asked for Kevin on the red issue. Then pass that on.",
    "",
    "Keep replies short.",
    "- Say one thing at a time, and only what Kevin needs to act on.",
    "- No status he didn't ask for. No lists of options unless he asks for them.",
  ].join("\n");

const text = (lines: string[]) => ({ content: [{ type: "text" as const, text: lines.length > 0 ? lines.join("\n") : "none" }], details: {} });

const section = (title: string, lines: string[]) => (lines.length > 0 ? [`${title}:`, ...lines.map(line => `  ${line}`)] : [`${title}: none`]);

export const chatContext = (pi: ExtensionAPI, { repo, github, state, agents, issueFiled, dispatch }: ChatContextOptions) => {
  let prompt: string | undefined;
  let repoName: Promise<string> | undefined;

  pi.on("session_start", async (_event, ctx) => {
    repoName = repo(ctx.cwd);
    prompt = about(ctx.cwd, await repoName.catch(error => `unknown (${(error as Error).message})`));
  });

  pi.on("before_agent_start", event => {
    if (prompt) { event.systemPromptOptions.sections.twilight_factory = prompt; }
  });

  const target = async (cwd: string) => ({ octokit: await github(), name: await (repoName ?? repo(cwd)) });

  const fetchTool = (name: (typeof TOOLS)[number], description: string, lines: (github: Octokit, repo: string) => Promise<string[]>) =>
    pi.registerTool({
      name,
      label: name,
      description,
      promptSnippet: description,
      parameters: Type.Object({}),
      execute: async (_id, _params, _signal, _onUpdate, ctx) => {
        const { octokit, name: repoFullName } = await target(ctx.cwd);
        return text(await lines(octokit, repoFullName));
      },
    });

  const issueLines = async (octokit: Octokit, name: string) => (await gh.openIssues(octokit, name)).map(gh.issueLine);
  const pullRequestLines = async (octokit: Octokit, name: string) => (await gh.pullRequestSummaries(octokit, name)).map(gh.pullRequestLine);
  const runLines = async (octokit: Octokit, name: string) => (await gh.recentRuns(octokit, name)).map(gh.runLine);

  pi.registerTool({
    name: "tf_state",
    label: "tf_state",
    description: "The current state of tf's CI state machine, as shown at the top of the pane.",
    promptSnippet: "The current state of tf's CI state machine",
    parameters: Type.Object({}),
    execute: async () => text([state() ?? "not known yet"]),
  });
  fetchTool("tf_pull_requests", "Open pull requests and the last few closed ones, one per line.", pullRequestLines);
  fetchTool("tf_issues", "Open issues (not pull requests), one per line.", issueLines);
  fetchTool("tf_ci_runs", `Recent ${gh.WORKFLOW} runs on main, newest first: kind, status, conclusion, head, URL.`, runLines);
  fetchTool(
    "tf_status",
    "Everything at once for a status question: tf's state, the agents tf runs, open issues, pull requests and recent CI runs on main.",
    async (octokit, name) => {
      const [issues, pullRequests, runs] = await Promise.all([issueLines(octokit, name), pullRequestLines(octokit, name), runLines(octokit, name)]);
      return [
        `State: ${state() ?? "not known yet"}`,
        ...section("Agents", agents()),
        ...section("Open issues", issues),
        ...section("Pull requests", pullRequests),
        ...section(`${gh.WORKFLOW} runs on main`, runs),
      ];
    },
  );
  pi.registerTool({
    name: "tf_file_issue",
    label: "tf_file_issue",
    description: "File a GitHub issue in this repository. Quote Kevin's own words in the body. Returns the issue number and URL.",
    promptSnippet: "File a GitHub issue with Kevin's words in the body",
    parameters: Type.Object({
      title: Type.String({ description: "A short title naming one concern" }),
      body: Type.String({ description: "Kevin's words, quoted, then any links, run IDs or file paths as context" }),
      labels: Type.Optional(Type.Array(Type.String(), { description: "Labels to add, e.g. icebox" })),
    }),
    execute: async (_id, params, _signal, _onUpdate, ctx) => {
      const { octokit, name } = await target(ctx.cwd);
      const issue = await gh.createIssue(octokit, name, params);
      issueFiled(ctx);
      return text([`Filed #${issue.number} ${issue.url}`]);
    },
  });
  pi.registerTool({
    name: "tf_dispatch",
    label: "tf_dispatch",
    description: "Start an agent on an open issue, the same as the a key on its row. The agent works the issue through to a pull request that fixes it.",
    promptSnippet: "Start an agent on an issue",
    parameters: Type.Object({ number: Type.Number({ description: "The issue's number" }) }),
    execute: async (_id, params, _signal, _onUpdate, ctx) =>
      text([(await dispatch(ctx, params.number)) ? `Started an agent on #${params.number}` : `#${params.number} already has an agent`]),
  });
};
