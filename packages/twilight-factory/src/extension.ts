import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import * as gh from "twilight-gh";
import { autoAgents } from "./auto-agents.js";
import { chatContext } from "./chat-context.js";
import { codeReload } from "./code-reload.js";
import { type Config, loadConfig, setAutoAgents } from "./config.js";
import { tfCore } from "./core.js";
import { liveContext } from "./live-context.js";
import { githubRepo } from "./github-repo.js";
import { registerConflictResolver, startConflictResolver } from "./conflict-resolver.js";
import { registerFlakeAuditor, registerFlakesCommand } from "./flake-auditor.js";
import { drilldownAgent, issueAgents, registerIssueAgent } from "./issue-agent.js";
import { showIssue } from "./issue-view.js";
import { manualRun } from "./manual-run.js";
import { chatNotices, noticeRouter } from "./notices.js";
import { pullRequestPane } from "./pr-pane.js";
import { redFixerOwner, registerRedFixer } from "./red-fixer.js";
import { releaseCheck } from "./release.js";
import { unlessRateLimit } from "./rate-limit.js";
import { openReview } from "./review-view.js";
import { openRunMenu } from "./run-menu.js";
import { registerSpecReviewer, type SpecEdit, startSpecReviewer } from "./spec-reviewer.js";
import { openAgent, piAgents } from "./subagents.js";
import { appConfigFile, githubToken, type Verification } from "./token.js";

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export default function tfExtension(pi: ExtensionAPI) {
  // Git and the config start while Pi builds its TUI, so the first status needs only GitHub.
  githubRepo(process.cwd()).catch(() => undefined);
  let firstConfig: Promise<Config> | undefined = loadConfig(process.cwd());
  firstConfig.catch(() => undefined);
  let agents: { dispose: () => void }[] = [];
  const toChat = chatNotices(pi);
  const releases = releaseCheck(due => pane.release(due));
  const pane = pullRequestPane(
    (ctx, number, row, notices) =>
      showIssue(ctx, number, async () => gh.issueDetail(gh.client(await githubToken(() => undefined)), await githubRepo(ctx.cwd), number), row, notices, drilldownAgent(pi, ctx, dispatched, number, () => dispatch(ctx, number))),
    ctx =>
      void openRunMenu(ctx, kind => startManualRun(ctx, kind), {
        on: async () => (await loadConfig(ctx.cwd)).agents.auto,
        set: async on => { await setAutoAgents(ctx.cwd, on); void coreOf(ctx).show(); },
      }),
    ctx => {
      const id = fixer.runId();
      if (id !== undefined) { openAgent(pi, ctx, id).catch((error: unknown) => ctx.ui.notify(`tf: ${message(error)}`, "warning")); }
    },
    ctx => void openReview(ctx),
    ctx => void releases.confirm(ctx, async (tag, sha) => {
        const url = await gh.createRelease(gh.client(await githubToken(signIn(ctx))), await githubRepo(ctx.cwd), tag, sha);
        void coreOf(ctx).machines.main();
        return url;
      }),
    (ctx, number) => dispatch(ctx, number),
  );
  let state: string | undefined;
  // Marks issues in the pane while an agent works on them (the fixer on the red issues, a resolver on its PR's issues, an issue's own agent), and those whose agents ran out of tries (#514).
  let redIssues: number[] = [];
  const resolving = new Map<symbol, number[]>();
  const showWorking = () => pane.working([...(fixer.working() ? redIssues : []), ...[...resolving.values()].flat(), ...dispatched.working()], dispatched.asking());
  const fixer = redFixerOwner(piAgents(pi), showWorking);
  const dispatched = issueAgents(piAgents(pi), showWorking);
  // The a key.
  const startIssueAgent = async (ctx: ExtensionContext, number: number) => dispatched.dispatch(ctx.cwd, gh.client(await githubToken(() => undefined)), await githubRepo(ctx.cwd), number);
  const dispatch = (ctx: ExtensionContext, number: number) =>
    void startIssueAgent(ctx, number).catch((error: unknown) => ctx.ui.notify(`tf: agent on #${number}: ${message(error)}`, "warning"));
  const autoDispatch = autoAgents(dispatched, () => dispatched.working().length + (fixer.working() ? 1 : 0) + resolving.size, pane.notice);
  // Auto mode starts agents after tend, so it knows which issues have one. A broken config already shows in the status.
  const tendIssueAgents = async (ctx: ExtensionContext, token: string, repo: string, config: Promise<Config>) => {
    const failed = unlessRateLimit(error => ctx.ui.notify(`tf: auto agents: ${message(error)}`, "warning"));
    try {
      await dispatched.tend(ctx.cwd, gh.client(token), repo, unlessRateLimit(error => ctx.ui.notify(`tf: issue agent: ${message(error)}`, "warning")));
      const loaded = await config.catch(() => undefined);
      if (loaded) { await autoDispatch(ctx, gh.client(token), repo, loaded.agents); }
    } catch (error) {
      failed(error);
    }
  };
  const showRedIssues = async (token: string, repo: string) => {
    redIssues = fixer.working() ? await gh.openRedIssues(gh.client(token), repo) : [];
    showWorking();
  };
  const startResolver = async (ctx: ExtensionContext, pr: gh.ConflictedPullRequest, onError: (error: unknown) => void) => {
    const key = Symbol(`conflict resolver on #${pr.number}`);
    resolving.set(key, []);
    const done = () => {
      resolving.delete(key);
      showWorking();
    };
    await startConflictResolver(piAgents(pi), ctx.cwd, pr, done).catch((error: unknown) => {
      done();
      throw error;
    });
    const markClosed = async () => {
      const github = gh.client(await githubToken(() => undefined));
      const closes = await gh.closingIssues(github, await githubRepo(ctx.cwd), pr.number);
      if (resolving.has(key)) {
        resolving.set(key, closes);
        showWorking();
      }
    };
    void markClosed().catch(onError);
  };
  const onBuilt = codeReload(pi);
  pi.registerCommand("review", { description: "Review the diff on main since the last review", handler: (_args, ctx) => openReview(ctx) });
  registerFlakesCommand(pi);
  const issueList = (issues: number[]) => issues.map(issue => `#${issue}`).join(", ");
  const agentLines = () => [
    ...(fixer.working() ? [`fixer on ${redIssues.length > 0 ? issueList(redIssues) : "main"}`] : []),
    ...[...resolving.entries()].map(([key, closes]) => (closes.length > 0 ? `${key.description} (closes ${issueList(closes)})` : `${key.description}`)),
    ...dispatched.working().map(issue => `agent on #${issue}`),
    ...dispatched.asking().map(issue => `#${issue} needs Kevin: its agents did not get a green pull request`),
  ];
  const github = async () => gh.client(await githubToken(() => undefined));
  // Only the pane's machine: filing an issue changes no other machine's inputs.
  const showIssues = (ctx: ExtensionContext) => {
    if (ctx.hasUI) { void coreOf(ctx).machines.pane(); }
  };
  chatContext(pi, { repo: githubRepo, github, state: () => state, agents: agentLines, issueFiled: showIssues });
  const signIn = (ctx: ExtensionContext) => ({ userCode, verificationUri }: Verification) => {
    ctx.ui.setWidget("tf-sign-in", [`Sign in to GitHub: enter ${userCode} at ${verificationUri}`]);
    pane.status("SIGN_IN");
  };

  const showState = (text: string, running?: gh.Kind, fixing?: number[], lastRun?: number) => {
    state = text;
    // A failed run with a moved head means the fix landed (see the state machine).
    const phase = fixer.phase(lastRun, text === "GO_PLAIN" || text === "GO_MEASURED");
    pane.status(text, running, fixing, phase);
    pane.agent(phase && fixer.attached() ? `fixer · ${phase}` : undefined);
    pane.phases(new Map(phase ? (fixing ?? []).map(issue => [issue, phase]) : []));
  };

  // tf's loop is core.ts; this draws what it reports in Pi and starts its agents.
  const host = (ctx: ExtensionContext) => tfCore({
    cwd: ctx.cwd,
    config: () => {
      const config = (ctx.cwd === process.cwd() && firstConfig) || loadConfig(ctx.cwd);
      firstConfig = undefined;
      return config;
    },
    screen: {
      signIn: verification => (verification ? signIn(ctx)(verification) : ctx.ui.setWidget("tf-sign-in", undefined)),
      state: showState,
      warn: pane.warn,
      issues: pane.show,
      fail: pane.fail,
      review: pane.review,
      notify: text => ctx.ui.notify(text, "warning"),
    },
    agents: {
      onRed: async (run, token, repo) => { await fixer.start(ctx.cwd, run, gh.client(token), repo); },
      tendFixer: (token, repo, fixing) => fixer.tend(ctx.cwd, gh.client(token), repo, fixing, unlessRateLimit(error => ctx.ui.notify(`tf: fixer: ${message(error)}`, "warning"))),
      tend: (token, repo, config) => tendIssueAgents(ctx, token, repo, config),
      showRed: showRedIssues,
    },
    afterState: (token, repo) => releases.check(token, repo),
  });
  let core: ReturnType<typeof host> | undefined;
  const coreOf = (ctx: ExtensionContext) => {
    core ??= host(ctx);
    return core;
  };

  // Dispatched like tf's own runs, so the state machine sees an ordinary run.
  const startManualRun = async (ctx: ExtensionContext, kind: gh.Kind) => {
    const token = await githubToken(signIn(ctx));
    const repo = await githubRepo(ctx.cwd);
    const app = await gh.readAppConfig(appConfigFile());
    await manualRun(token, app, repo, kind, () => void coreOf(ctx).machines.main(), () => agents.length > 0);
  };

  pi.on("session_start", liveContext(pi, async (_event, ctx) => {
    if (!ctx.hasUI) { return; }
    pane.attach(ctx);
    agents = [registerRedFixer(pi), registerConflictResolver(pi), registerSpecReviewer(pi), registerIssueAgent(pi), registerFlakeAuditor(pi)];
    void coreOf(ctx).show();
    const onError = unlessRateLimit(error => ctx.ui.notify(`tf: ${message(error)}`, "warning"));
    const onNotice = noticeRouter(pane.notice, async n => gh.closingIssues(gh.client(await githubToken(() => undefined)), await githubRepo(ctx.cwd), n), toChat, onError);
    const onConflict = async (pr: gh.ConflictedPullRequest) => {
      await startResolver(ctx, pr, onError);
      onNotice(`#${pr.number} has conflicts: started the conflict resolver`);
    };
    const onSpecEdit = async (edit: SpecEdit) => {
      await startSpecReviewer(piAgents(pi), ctx.cwd, edit);
      onNotice(`#${edit.number} changed specs: started the spec reviewer`);
    };
    void coreOf(ctx).start({ conflicts: { start: onConflict, show: pane.conflicted }, closed: { onNotice, onSpecEdit, onBuilt: onBuilt(ctx, onNotice) }, onError });
  }));
  pi.on("session_shutdown", async () => {
    core?.stop();
    core = undefined;
    for (const agent of agents) { agent.dispose(); }
    agents = [];
    pane.dispose();
  });
}
