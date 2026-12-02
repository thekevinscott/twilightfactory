import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import * as gh from "twilight-gh";
import { twilightStateMachine, type Inputs } from "twilight-state-machine";
import { autoAgents } from "./auto-agents.js";
import { chatContext } from "./chat-context.js";
import { type Config, intervals, loadConfig, setAutoAgents, timing } from "./config.js";
import { githubRepo } from "./github-repo.js";
import { registerConflictResolver, startConflictResolver } from "./conflict-resolver.js";
import { drilldownAgent, issueAgents, registerIssueAgent } from "./issue-agent.js";
import { showIssue } from "./issue-view.js";
import { issueWatch } from "./issue-watch.js";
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

type FailedRun = Pick<gh.Run, "id" | "url" | "headSha">;

const currentState = async (token: string, repo: string, config: Config, onRed: (run: FailedRun) => Promise<void>): Promise<{ state: string; running?: gh.Kind; fixing?: number[]; lastRun?: number }> => {
  const github = gh.client(token);
  // Read on every refresh so a broken app config shows in the status rather than falling back to the user.
  const app = await gh.readAppConfig(appConfigFile());
  let headSha: string | undefined;
  const seen: { lastRun?: gh.Run | null; fixing?: number[] } = {};
  const inputs: Inputs = {
    lastRun: async () => {
      seen.lastRun = await gh.lastRun(github, repo);
      return seen.lastRun;
    },
    lastMeasuredRun: () => gh.lastMeasuredRun(github, repo),
    head: async () => {
      headSha = await gh.head(github, repo);
      return headSha;
    },
    openRedIssue: () => gh.openRedIssues(github, repo).then(issues => { seen.fixing = issues; return issues.length > 0; }),
  };
  const state = await twilightStateMachine({ ...inputs, ...intervals(config) });
  if (state === "GO_PLAIN" || state === "GO_MEASURED") {
    // GO_MEASURED can be decided before the state machine reads head.
    const sha = headSha ?? (await inputs.head());
    await gh.dispatchOnce(github, gh.dispatchClient(token, app), repo, sha, state === "GO_PLAIN" ? "plain" : "measured");
  }
  // FILE_ISSUE holds until the fixer files its issue; the fixer works out on each refresh whether one is at work.
  const run = seen.lastRun;
  if (state === "FILE_ISSUE" && run) { await onRed(run); }
  // Labels with the red issues the state read fetched; none were read while a run is going or main is green.
  await gh.labelRedFixes(github, repo, seen.fixing ?? []);
  return run && run.status !== "completed" ? { state, running: gh.runKind(run) } : { state, fixing: seen.fixing, lastRun: run?.id };
};

// The rip cord: what a full review bar does is undecided (#178). Stopping merges or runs changes the state machine, which needs Kevin's approval.
const pullRipCord = (_lines: number) => undefined;

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export default function tfExtension(pi: ExtensionAPI) {
  // Git and the config start while Pi builds its TUI, so the first status needs only GitHub.
  githubRepo(process.cwd()).catch(() => undefined);
  let firstConfig: Promise<Config> | undefined = loadConfig(process.cwd());
  firstConfig.catch(() => undefined);
  let timer: NodeJS.Timeout | undefined;
  let watch: { stop: () => void } | undefined;
  let events: Awaited<ReturnType<typeof pullRequestEvents>> | undefined;
  let agents: { dispose: () => void }[] = [];
  const toChat = chatNotices(pi);
  const releases = releaseCheck(due => pane.release(due));
  const pane = pullRequestPane(
    (ctx, number, epic, notices) =>
      showIssue(ctx, number, async () => gh.issueDetail(gh.client(await githubToken(() => undefined)), await githubRepo(ctx.cwd), number), epic, notices, drilldownAgent(pi, ctx, dispatched, number, () => dispatch(ctx, number))),
    ctx =>
      void openRunMenu(ctx, kind => startManualRun(ctx, kind), {
        on: async () => (await loadConfig(ctx.cwd)).agents.auto,
        set: async on => {
          await setAutoAgents(ctx.cwd, on);
          void show(ctx);
        },
      }),
    ctx => {
      const id = fixer.runId();
      if (id !== undefined) { openAgent(pi, ctx, id).catch((error: unknown) => ctx.ui.notify(`tf: ${message(error)}`, "warning")); }
    },
    ctx => void openReview(ctx),
    ctx => void releases.confirm(ctx, async (tag, sha) => {
        const url = await gh.createRelease(gh.client(await githubToken(signIn(ctx))), await githubRepo(ctx.cwd), tag, sha);
        void show(ctx);
        return url;
      }),
    (ctx, number) => dispatch(ctx, number),
  );
  let state: string | undefined;
  // Marks issues in the pane while an agent works on them: the fixer on the red issues, a resolver on its PR's issues, an issue's own agent.
  let redIssues: number[] = [];
  const resolving = new Map<symbol, number[]>();
  const showWorking = () => pane.working([...(fixer.working() ? redIssues : []), ...[...resolving.values()].flat(), ...dispatched.working()]);
  const fixer = redFixerOwner(pi, showWorking);
  const dispatched = issueAgents(pi, showWorking);
  // The a key and the chat's tf_dispatch.
  const startIssueAgent = async (ctx: ExtensionContext, number: number) => dispatched.dispatch(ctx.cwd, await githubRepo(ctx.cwd), number);
  const dispatch = (ctx: ExtensionContext, number: number) =>
    void startIssueAgent(ctx, number).catch((error: unknown) => ctx.ui.notify(`tf: agent on #${number}: ${message(error)}`, "warning"));
  const autoDispatch = autoAgents(dispatched, () => dispatched.working().length + (fixer.working() ? 1 : 0) + resolving.size, pane.notice);
  // Auto mode starts agents after tend, so it knows which issues have one. A broken config already shows in the status.
  const tendIssueAgents = async (ctx: ExtensionContext, token: string, repo: string, config: Promise<Config>) => {
    try {
      await dispatched.tend(ctx.cwd, gh.client(token), repo, unlessRateLimit(error => ctx.ui.notify(`tf: issue agent: ${message(error)}`, "warning")));
      const loaded = await config.catch(() => undefined);
      if (loaded) { await autoDispatch(ctx, gh.client(token), repo, loaded.agents); }
    } catch (error) {
      unlessRateLimit(failure => ctx.ui.notify(`tf: auto agents: ${message(failure)}`, "warning"))(error);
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
  pi.registerCommand("review", {
    description: "Review the diff on main since the last review",
    handler: (_args, ctx) => openReview(ctx),
  });
  const issueList = (issues: number[]) => issues.map(issue => `#${issue}`).join(", ");
  const agentLines = () => [
    ...(fixer.working() ? [`fixer on ${redIssues.length > 0 ? issueList(redIssues) : "main"}`] : []),
    ...[...resolving.entries()].map(([key, closes]) => (closes.length > 0 ? `${key.description} (closes ${issueList(closes)})` : `${key.description}`)),
    ...dispatched.working().map(issue => `agent on #${issue}`),
    ...dispatched.asking().map(issue => `#${issue} needs Kevin: its agents did not get a green pull request`),
  ];
  const github = async () => gh.client(await githubToken(() => undefined));
  // Only the issue list, not a whole refresh: filing an issue changes nothing else tf reads.
  const showIssues = (ctx: ExtensionContext) => {
    if (!ctx.hasUI) { return; }
    void Promise.all([github(), githubRepo(ctx.cwd)])
      .then(([octokit, repo]) => gh.paneIssues(octokit, repo))
      .then(pane.show, unlessRateLimit(error => pane.fail(message(error))));
  };
  chatContext(pi, { repo: githubRepo, github, state: () => state, agents: agentLines, issueFiled: showIssues, dispatch: startIssueAgent });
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

  const show = async (ctx: ExtensionContext) => {
    const showState = (text: string, running?: gh.Kind, fixing?: number[], lastRun?: number) => {
      state = text;
      // A failed run with a moved head means the fix landed (see the state machine).
      const phase = fixer.phase(lastRun, text === "GO_PLAIN" || text === "GO_MEASURED");
      pane.status(text, running, fixing, phase);
      pane.agent(phase && fixer.attached() ? `fixer · ${phase}` : undefined);
      pane.phases(new Map(phase ? (fixing ?? []).map(issue => [issue, phase]) : []));
    };
    // Reads only git, so it shows while signed out.
    void showReview(ctx);
    let token: string;
    let repo: string;
    try {
      token = await githubToken(signIn(ctx));
      repo = await githubRepo(ctx.cwd);
    } catch (error) {
      ctx.ui.setWidget("tf-sign-in", undefined);
      showState(error instanceof NoClientIdError ? error.message : `error: ${message(error)}`);
      return;
    }
    ctx.ui.setWidget("tf-sign-in", undefined);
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
      tendIssueAgents(ctx, token, repo, config),
      gh.autoMergeOpen(gh.client(token), repo, (number, error) => autoMergeFailed(ctx, number, error)).catch(unlessRateLimit(error => ctx.ui.notify(`tf: auto-merge: ${message(error)}`, "warning"))),
      gh.paneIssues(gh.client(token), repo).then(issues => {
        pane.show(issues);
        return closeEpics(ctx, token, repo, issues);
      }, unlessRateLimit(error => pane.fail(message(error)))),
    ]);
  };

  // Dispatched like tf's own runs, so the state machine sees an ordinary run.
  const startManualRun = async (ctx: ExtensionContext, kind: gh.Kind) => {
    const token = await githubToken(signIn(ctx));
    const repo = await githubRepo(ctx.cwd);
    const app = await gh.readAppConfig(appConfigFile());
    await gh.startRun(gh.dispatchClient(token, app), repo, kind);
    void show(ctx);
  };

  pi.on("session_start", async (_event, ctx) => {
    if (!ctx.hasUI) {
      return;
    }
    pane.attach(ctx);
    agents = [registerRedFixer(pi), registerConflictResolver(pi), registerSpecReviewer(pi), registerIssueAgent(pi)];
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
        timer = setInterval(() => void show(ctx), refresh);
        watch = issueWatch(async () => gh.issueListTag(gh.client(await githubToken(() => undefined)), await githubRepo(ctx.cwd)), () => void show(ctx), every);
        return pullRequestEvents(ctx.cwd, signIn(ctx), onError, { start: onConflict, show: pane.conflicted }, { onNotice, onSpecEdit, onMerged: pane.merged }, poll);
      })
      .then(source => {
        if (source === undefined || timer === undefined) { return; }
        events = source;
        return source.start();
      })
      .catch(error => {
        // The status already reports a missing client id.
        if (!(error instanceof NoClientIdError)) { onError(error); }
      });
  });

  pi.on("session_shutdown", async () => {
    clearInterval(timer);
    timer = undefined;
    watch?.stop();
    watch = undefined;
    for (const agent of agents) { agent.dispose(); }
    agents = [];
    events?.stop();
    events = undefined;
    pane.dispose();
  });
}
