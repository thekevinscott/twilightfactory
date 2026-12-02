import * as gh from "twilight-gh";
import { autoAgents } from "./auto-agents.js";
import { claudeAgents } from "./claude-agents.js";
import { conflictResolverAgent, startConflictResolver } from "./conflict-resolver.js";
import { tfCore } from "./core.js";
import { issueAgent, issueAgents } from "./issue-agent.js";
import { unlessRateLimit } from "./rate-limit.js";
import { redFixerAgent, redFixerOwner } from "./red-fixer.js";
import { specReviewerAgent, startSpecReviewer } from "./spec-reviewer.js";

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

// tf's loop with no screen: it prints what a screen would show, each line once until it changes.
// Its agents are Claude Code sessions, each a `claude` process in its worktree (claude-agents.ts, #544).
export const run = (cwd: string) => {
  const last = new Map<string, string>();
  const print = (kind: string, text: string | undefined) => {
    if (last.get(kind) === text) { return; }
    last.set(kind, text ?? "");
    if (text !== undefined) { process.stdout.write(`${kind}: ${text}\n`); }
  };
  const notify = (text: string) => process.stdout.write(`${text}\n`);
  const warn = (what: string) => unlessRateLimit(error => notify(`tf: ${what}: ${message(error)}`));
  const startAgent = claudeAgents([redFixerAgent, issueAgent, conflictResolverAgent, specReviewerAgent]);
  // `tf run` draws no agent marks; the owners still need a listener.
  const fixer = redFixerOwner(startAgent, () => undefined);
  const dispatched = issueAgents(startAgent, () => undefined);
  let resolvers = 0;
  const issueList = (numbers: number[]) => numbers.map(number => `#${number}`).join(", ");
  const autoDispatch = autoAgents(dispatched, () => dispatched.working().length + (fixer.working() ? 1 : 0) + resolvers, (numbers, text) =>
    notify(`${issueList(numbers)}: ${text}`));
  // Auto mode's ExtensionContext needs only cwd and a way to warn.
  const ctx = { cwd, ui: { notify } } as unknown as Parameters<typeof autoDispatch>[0];
  const core = tfCore({
    cwd,
    screen: {
      signIn: verification => print("sign in", verification && `enter ${verification.userCode} at ${verification.verificationUri}`),
      state: (text, running) => print("main", running ? `${text} (${running} run in progress)` : text),
      warn: warning => print("warning", warning),
      issues: issues => print("issues", `${issues.length} open`),
      fail: text => print("issues", text),
      review: ({ text }) => print("review", text),
      notify,
    },
    agents: {
      onRed: async (failed, token, repo) => { await fixer.start(cwd, failed, gh.client(token), repo); },
      tendFixer: (token, repo, fixing) => fixer.tend(cwd, gh.client(token), repo, fixing, warn("fixer")),
      tend: async (token, repo, config) => {
        try {
          await dispatched.tend(cwd, gh.client(token), repo, warn("issue agent"));
          const loaded = await config.catch(() => undefined);
          if (loaded) { await autoDispatch(ctx, gh.client(token), repo, loaded.agents); }
        } catch (error) {
          warn("auto agents")(error);
        }
      },
      showRed: async () => undefined,
    },
  });
  const onError = (error: unknown) => process.stderr.write(`tf: ${message(error)}\n`);
  const onConflict = async (pr: gh.ConflictedPullRequest) => {
    resolvers += 1;
    const done = () => { resolvers -= 1; };
    await startConflictResolver(startAgent, cwd, pr, done).catch((error: unknown) => {
      done();
      throw error;
    });
    notify(`#${pr.number} has conflicts: started the conflict resolver`);
  };
  void core.show();
  void core.start({
    conflicts: { start: onConflict, show: () => undefined },
    closed: {
      onNotice: notify,
      onSpecEdit: async edit => {
        await startSpecReviewer(startAgent, cwd, edit);
        notify(`#${edit.number} changed specs: started the spec reviewer`);
      },
      onBuilt: () => undefined,
    },
    onError,
  });
};
