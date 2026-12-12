import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import * as gh from 'twilight-gh';
import { chatContext } from './chat-context.js';
import { codeReload } from './code-reload.js';
import { type Config, loadConfig } from './config.js';
import { tfCore } from './core.js';
import { liveContext } from './live-context.js';
import { githubRepo } from './github-repo.js';
import { registerFlakeAuditor, registerFlakesCommand } from './flake-auditor.js';
import { drilldownAgent, issueAgents, registerIssueAgent } from './issue-agent.js';
import { showIssue } from './issue-view.js';
import { manualRun } from './manual-run.js';
import { chatNotices, noticeRouter } from './notices.js';
import { pullRequestPane } from './pr-pane.js';
import { releaseCheck } from './release-confirm.js';
import { unlessRateLimit } from './rate-limit.js';
import { openRunMenu } from './run-menu.js';
import type { RunTiming } from './status-row.js';
import { piAgents } from './subagents.js';
import { appConfigFile, githubToken, type Verification } from './token.js';

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export default function tfExtension(pi: ExtensionAPI) {
  // Git and the config start while Pi builds its TUI, so the first status needs only GitHub.
  githubRepo(process.cwd()).catch(() => undefined);
  let firstConfig: Promise<Config> | undefined = loadConfig(process.cwd());
  firstConfig.catch(() => undefined);
  let agents: { dispose: () => void }[] = [];
  const toChat = chatNotices(pi);
  // The loop retries a failed read on every tick. Repeats would fill the chat and push its notices under the pane (#3201).
  const warned = new Set<string>();
  const warnOnce = (ctx: ExtensionContext, text: string) => {
    if (!warned.has(text)) {
      warned.add(text);
      ctx.ui.notify(text, 'warning');
    }
  };
  const releases = releaseCheck(due => pane.release(due));
  const pane = pullRequestPane(
    (ctx, number, row, notices) =>
      showIssue(
        ctx,
        number,
        async () => gh.issueDetail(gh.client(await githubToken(() => undefined)), await githubRepo(ctx.cwd), number),
        row,
        notices,
        drilldownAgent(pi, ctx, dispatched, number, () => dispatch(ctx, number)),
      ),
    ctx => void openRunMenu(ctx, kind => startManualRun(ctx, kind)),
    () => undefined,
    ctx =>
      void releases.confirm(ctx, async (tag, sha) => {
        const url = await gh.createRelease(gh.client(await githubToken(signIn(ctx))), await githubRepo(ctx.cwd), tag, sha);
        void coreOf(ctx).machines.main();
        return url;
      }),
    (ctx, number) => dispatch(ctx, number),
  );
  let state: string | undefined;
  // Marks issues in the pane while their own agent works on them, and those whose agents ran out of tries (#514).
  const showWorking = () => pane.working(dispatched.working(), dispatched.asking());
  const dispatched = issueAgents(piAgents(pi), showWorking);
  // The a key.
  const startIssueAgent = async (ctx: ExtensionContext, number: number) =>
    dispatched.dispatch(ctx.cwd, gh.client(await githubToken(() => undefined)), await githubRepo(ctx.cwd), number);
  const dispatch = (ctx: ExtensionContext, number: number) =>
    void startIssueAgent(ctx, number).catch((error: unknown) => ctx.ui.notify(`tf: agent on #${number}: ${message(error)}`, 'warning'));
  const tendIssueAgents = (ctx: ExtensionContext, token: string, repo: string) =>
    dispatched.tend(
      ctx.cwd,
      gh.client(token),
      repo,
      unlessRateLimit(error => ctx.ui.notify(`tf: issue agent: ${message(error)}`, 'warning')),
    );
  const onBuilt = codeReload(pi);
  registerFlakesCommand(pi);
  const agentLines = () => [...dispatched.working().map(issue => `agent on #${issue}`), ...dispatched.asking().map(issue => `#${issue} needs Kevin`)];
  const github = async () => gh.client(await githubToken(() => undefined));
  // Only the pane's machine: filing an issue changes no other machine's inputs.
  const showIssues = (ctx: ExtensionContext) => {
    if (ctx.hasUI) {
      void coreOf(ctx).machines.pane();
    }
  };
  chatContext(pi, { repo: githubRepo, github, state: () => state, agents: agentLines, issueFiled: showIssues });
  const signIn =
    (ctx: ExtensionContext) =>
    ({ userCode, verificationUri }: Verification) => {
      ctx.ui.setWidget('tf-sign-in', [`Sign in to GitHub: enter ${userCode} at ${verificationUri}`]);
      pane.status('SIGN_IN');
    };

  const showState = (text: string, running?: gh.Kind, fixing?: number[], _lastRun?: number, timing?: RunTiming) => {
    state = text;
    pane.status(text, running, fixing, timing);
  };

  // tf's loop is core.ts; this draws what it reports in Pi and starts its agents.
  const host = (ctx: ExtensionContext) =>
    tfCore({
      cwd: ctx.cwd,
      config: () => {
        const config = (ctx.cwd === process.cwd() && firstConfig) || loadConfig(ctx.cwd);
        firstConfig = undefined;
        return config;
      },
      screen: {
        signIn: verification => (verification ? signIn(ctx)(verification) : ctx.ui.setWidget('tf-sign-in', undefined)),
        state: showState,
        warn: pane.warn,
        issues: pane.show,
        fail: pane.fail,
        notify: text => warnOnce(ctx, text),
      },
      agents: {
        tend: (token, repo) => tendIssueAgents(ctx, token, repo),
      },
      afterState: (client, repo) => releases.check(client, repo, ctx.cwd),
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
    await manualRun(
      token,
      app,
      repo,
      kind,
      () => void coreOf(ctx).machines.main(),
      () => agents.length > 0,
    );
  };

  pi.on(
    'session_start',
    liveContext(pi, async (_event, ctx) => {
      if (!ctx.hasUI) {
        return;
      }
      pane.attach(ctx);
      agents = [registerIssueAgent(pi), registerFlakeAuditor(pi)];
      void coreOf(ctx).show();
      const onError = unlessRateLimit(error => warnOnce(ctx, `tf: ${message(error)}`));
      const onNotice = noticeRouter(
        pane.notice,
        async n => gh.closingIssues(gh.client(await githubToken(() => undefined)), await githubRepo(ctx.cwd), n),
        toChat,
        onError,
      );
      void coreOf(ctx).start({ conflicts: { show: pane.conflicted }, closed: { onNotice, onBuilt: onBuilt(ctx, onNotice) }, onError });
    }),
  );
  pi.on('session_shutdown', async () => {
    void core?.stop();
    core = undefined;
    for (const agent of agents) {
      agent.dispose();
    }
    agents = [];
    pane.dispose();
  });
}
