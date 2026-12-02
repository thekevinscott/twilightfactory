import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import * as gh from "twilight-gh";
import { autoAgents } from "./auto-agents.js";
import { chatContext } from "./chat-context.js";
import { codeReload } from "./code-reload.js";
import { type Config, loadConfig, setAutoAgents, timing } from "./config.js";
import { currentState } from "./current-state.js";
import { entity, listen } from "./entity.js";
import { liveContext } from "./live-context.js";
import { githubRepo } from "./github-repo.js";
import { registerConflictResolver, startConflictResolver } from "./conflict-resolver.js";
import { registerFlakeAuditor, registerFlakesCommand } from "./flake-auditor.js";
import { drilldownAgent, issueAgents, registerIssueAgent } from "./issue-agent.js";
import { showIssue } from "./issue-view.js";
import { manualRun } from "./manual-run.js";
import { chatNotices, noticeRouter } from "./notices.js";
import { pullRequestPane } from "./pr-pane.js";
import { isFull, reviewBar, reviewSize, unreviewedLines } from "./review-bar.js";
import { redFixerOwner, registerRedFixer } from "./red-fixer.js";
import { releaseCheck } from "./release.js";
import { pausedLine, unlessRateLimit } from "./status-row.js";
import { openReview } from "./review-view.js";
import { openRunMenu } from "./run-menu.js";
import { pullRequestEvents } from "./pull-request-events.js";
import { registerSpecReviewer, type SpecEdit, startSpecReviewer } from "./spec-reviewer.js";
import { openAgent } from "./subagents.js";
import { appConfigFile, githubToken, NoClientIdError, type Verification } from "./token.js";

// The rip cord: what a full review bar does is undecided (#178). Stopping merges or runs changes the state machine, which needs Kevin's approval.
const pullRipCord = (_lines: number) => undefined;

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export default function tfExtension(pi: ExtensionAPI) {
  // Git and the config start while Pi builds its TUI, so the first status needs only GitHub.
  githubRepo(process.cwd()).catch(() => undefined);
  let firstConfig: Promise<Config> | undefined = loadConfig(process.cwd());
  firstConfig.catch(() => undefined);
  // Stops every entity's listeners; set once they start.
  let stopListening: (() => void) | undefined;
  let events: Awaited<ReturnType<typeof pullRequestEvents>> | undefined;
  let agents: { dispose: () => void }[] = [];
  const toChat = chatNotices(pi);
  const releases = releaseCheck(due => pane.release(due));
  const pane = pullRequestPane(
    (ctx, number, row, notices) =>
      showIssue(ctx, number, async () => gh.issueDetail(gh.client(await githubToken(() => undefined)), await githubRepo(ctx.cwd), number), row, notices, drilldownAgent(pi, ctx, dispatched, number, () => dispatch(ctx, number))),
    ctx =>
      void openRunMenu(ctx, kind => startManualRun(ctx, kind), {
        on: async () => (await loadConfig(ctx.cwd)).agents.auto,
        set: async on => { await setAutoAgents(ctx.cwd, on); void show(ctx); },
      }),
    ctx => {
      const id = fixer.runId();
      if (id !== undefined) { openAgent(pi, ctx, id).catch((error: unknown) => ctx.ui.notify(`tf: ${message(error)}`, "warning")); }
    },
    ctx => void openReview(ctx),
    ctx => void releases.confirm(ctx, async (tag, sha) => {
        const url = await gh.createRelease(gh.client(await githubToken(signIn(ctx))), await githubRepo(ctx.cwd), tag, sha);
        void machinesOf(ctx).main();
        return url;
      }),
    (ctx, number) => dispatch(ctx, number),
  );
  let state: string | undefined;
  // Marks issues in the pane while an agent works on them (the fixer on the red issues, a resolver on its PR's issues, an issue's own agent), and those whose agents ran out of tries (#514).
  let redIssues: number[] = [];
  const resolving = new Map<symbol, number[]>();
  const showWorking = () => pane.working([...(fixer.working() ? redIssues : []), ...[...resolving.values()].flat(), ...dispatched.working()], dispatched.asking());
  const fixer = redFixerOwner(pi, showWorking);
  const dispatched = issueAgents(pi, showWorking);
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
    await startConflictResolver(pi, ctx.cwd, pr, done).catch((error: unknown) => {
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
    if (ctx.hasUI) { void machinesOf(ctx).pane(); }
  };
  chatContext(pi, { repo: githubRepo, github, state: () => state, agents: agentLines, issueFiled: showIssues });
  const signIn = (ctx: ExtensionContext) => ({ userCode, verificationUri }: Verification) => {
    ctx.ui.setWidget("tf-sign-in", [`Sign in to GitHub: enter ${userCode} at ${verificationUri}`]);
    pane.status("SIGN_IN");
  };

  // Every refresh tries again, so each failure is shown once per tf session.
  const autoMergeWarnings = new Set<string>();
  const autoMergeFailed = (ctx: ExtensionContext, number: number, error: unknown) => {
    const line = `tf: auto-merge #${number}: ${message(error)}`;
    if (!(gh.isRateLimit(error) || autoMergeWarnings.has(line))) { ctx.ui.notify(line, "warning"); }
    autoMergeWarnings.add(line);
  };

  const showReview = async (ctx: ExtensionContext) => {
    try {
      const size = reviewSize(await loadConfig(ctx.cwd));
      const lines = await unreviewedLines(ctx.cwd);
      pane.review({ text: reviewBar(lines, size), full: isFull(lines, size) });
      if (isFull(lines, size)) { pullRipCord(lines); }
    } catch (error) {
      pane.review({ text: `review: ${message(error).split("\n")[0]}`, full: true });
    }
  };

  // An open epic whose sub-issues are all closed is done (#442).
  const closeEpics = async (ctx: ExtensionContext, token: string, repo: string, issues: gh.IssueStatus[]) => {
    try {
      await gh.closeDoneEpics(gh.client(token), repo, issues);
    } catch (error) {
      unlessRateLimit(failure => ctx.ui.notify(`tf: close epic: ${message(failure)}`, "warning"))(error);
    }
  };

  const showState = (text: string, running?: gh.Kind, fixing?: number[], lastRun?: number) => {
    state = text;
    // A failed run with a moved head means the fix landed (see the state machine).
    const phase = fixer.phase(lastRun, text === "GO_PLAIN" || text === "GO_MEASURED");
    pane.status(text, running, fixing, phase);
    pane.agent(phase && fixer.attached() ? `fixer · ${phase}` : undefined);
    pane.phases(new Map(phase ? (fixing ?? []).map(issue => [issue, phase]) : []));
  };

  const signedIn = async (ctx: ExtensionContext) => {
    const token = await githubToken(signIn(ctx));
    const repo = await githubRepo(ctx.cwd);
    ctx.ui.setWidget("tf-sign-in", undefined);
    return { token, repo };
  };

  // The main machine, plus what hangs off its state: the fixer, the red issues it marks, the release check.
  const runMain = async (ctx: ExtensionContext) => {
    let token: string;
    let repo: string;
    try {
      ({ token, repo } = await signedIn(ctx));
    } catch (error) {
      ctx.ui.setWidget("tf-sign-in", undefined);
      showState(error instanceof NoClientIdError ? error.message : `error: ${message(error)}`);
      return;
    }
    const config = (ctx.cwd === process.cwd() && firstConfig) || loadConfig(ctx.cwd);
    firstConfig = undefined;
    await Promise.all([
      // After the state, so the release check never holds it up.
      // A broken config holds tf back, as a broken app config does, rather than running on guessed settings.
      config
        .then(loaded => currentState(token, repo, loaded, run => fixer.start(ctx.cwd, run, gh.client(token), repo)).finally(() => pane.warn(loaded.warning)))
        .then(async ({ state: next, running, fixing, lastRun }) => {
          // Before the status, which shows the phase tend derives.
          if (next === "STOP" && fixing && fixing.length > 0) {
            await fixer.tend(ctx.cwd, gh.client(token), repo, fixing, unlessRateLimit(error => ctx.ui.notify(`tf: fixer: ${message(error)}`, "warning")));
          }
          showState(next, running, fixing, lastRun);
        }, (error: unknown) => showState(gh.isRateLimit(error) ? pausedLine(error) : `error: ${message(error)}`)).then(() => releases.check(token, repo)),
      showRedIssues(token, repo).catch(unlessRateLimit(error => pane.fail(message(error)))),
    ]);
  };

  // The other machines leave a failed sign-in to main, so the status shows it once.
  const whenSignedIn = (ctx: ExtensionContext, run: (token: string, repo: string) => Promise<unknown>) => async () => {
    const found = await signedIn(ctx).catch(() => undefined);
    if (found) { await run(found.token, found.repo); }
  };

  // One entity per machine; each reruns alone when one of its inputs changes (#448). See docs/state-machines.
  const entities = (ctx: ExtensionContext) => ({
    main: entity(() => runMain(ctx)),
    pane: entity(whenSignedIn(ctx, (token, repo) => gh.paneIssues(gh.client(token), repo).then(issues => {
      pane.show(issues);
      return closeEpics(ctx, token, repo, issues);
    }, unlessRateLimit(error => pane.fail(message(error)))))),
    autoMerge: entity(whenSignedIn(ctx, (token, repo) =>
      gh.autoMergeOpen(gh.client(token), repo, (number, error) => autoMergeFailed(ctx, number, error)).catch(unlessRateLimit(error => ctx.ui.notify(`tf: auto-merge: ${message(error)}`, "warning"))))),
    agents: entity(whenSignedIn(ctx, (token, repo) => tendIssueAgents(ctx, token, repo, loadConfig(ctx.cwd)))),
    // Reads only git, so it shows while signed out.
    review: entity(() => showReview(ctx)),
  });
  let machines: ReturnType<typeof entities> | undefined;
  const machinesOf = (ctx: ExtensionContext) => {
    machines ??= entities(ctx);
    return machines;
  };
  // A restart reruns every machine once.
  const show = (ctx: ExtensionContext) => Promise.all(Object.values(machinesOf(ctx)).map(rerun => rerun()));

  // Dispatched like tf's own runs, so the state machine sees an ordinary run.
  const startManualRun = async (ctx: ExtensionContext, kind: gh.Kind) => {
    const token = await githubToken(signIn(ctx));
    const repo = await githubRepo(ctx.cwd);
    const app = await gh.readAppConfig(appConfigFile());
    await manualRun(token, app, repo, kind, () => void machinesOf(ctx).main(), () => agents.length > 0);
  };

  pi.on("session_start", liveContext(pi, async (_event, ctx) => {
    if (!ctx.hasUI) { return; }
    pane.attach(ctx);
    agents = [registerRedFixer(pi), registerConflictResolver(pi), registerSpecReviewer(pi), registerIssueAgent(pi), registerFlakeAuditor(pi)];
    void show(ctx);
    const onError = unlessRateLimit(error => ctx.ui.notify(`tf: ${message(error)}`, "warning"));
    const onNotice = noticeRouter(pane.notice, async n => gh.closingIssues(gh.client(await githubToken(() => undefined)), await githubRepo(ctx.cwd), n), toChat, onError);
    const onConflict = async (pr: gh.ConflictedPullRequest) => {
      await startResolver(ctx, pr, onError);
      onNotice(`#${pr.number} has conflicts: started the conflict resolver`);
    };
    const onSpecEdit = async (edit: SpecEdit) => {
      await startSpecReviewer(pi, ctx.cwd, edit);
      onNotice(`#${edit.number} changed specs: started the spec reviewer`);
    };
    timing(ctx.cwd)
      .then(({ poll, refresh, watch: every }) => {
        // Shut down while the config loaded.
        if (agents.length === 0) { return; }
        const hub = gh.subscriptions({ github, repo: () => githubRepo(ctx.cwd) });
        const { main, pane: issues, autoMerge, agents: tendAgents, review } = machinesOf(ctx);
        const stops = [
          // `refresh` stands for the clock (interval_ms) and the fixer's process.
          listen(hub, { endpoints: [gh.mainRunsEndpoint, gh.headEndpoint, gh.redIssuesEndpoint], watch: every, timer: refresh }, () => void main()),
          // The open issue list holds open PRs too, so a new or updated issue or PR shows within seconds (#441).
          listen(hub, { endpoints: [gh.openIssuesEndpoint], watch: every }, () => void issues()),
          listen(hub, { endpoints: [gh.openPullsEndpoint], watch: every }, () => void autoMerge()),
          // Agents are processes in worktrees; the review bar reads git. No listener reaches either, so a timer does.
          listen(hub, { watch: every, timer: refresh }, () => void tendAgents()),
          listen(hub, { watch: every, timer: refresh }, () => void review()),
        ];
        stopListening = () => {
          for (const stop of stops) { stop(); }
          hub.stop();
        };
        return pullRequestEvents(ctx.cwd, signIn(ctx), onError, { start: onConflict, show: pane.conflicted }, { onNotice, onSpecEdit, onBuilt: onBuilt(ctx, onNotice) }, poll);
      })
      .then(source => {
        if (source === undefined || stopListening === undefined) { return; }
        events = source;
        return source.start();
      })
      .catch(error => {
        // The status already reports a missing client id.
        if (!(error instanceof NoClientIdError)) { onError(error); }
      });
  }));
  pi.on("session_shutdown", async () => {
    stopListening?.();
    stopListening = undefined;
    machines = undefined;
    for (const agent of agents) { agent.dispose(); }
    agents = [];
    events?.stop();
    events = undefined;
    pane.dispose();
  });
}
