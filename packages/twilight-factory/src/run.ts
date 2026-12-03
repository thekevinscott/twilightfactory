import * as gh from "twilight-gh";
import { closeSuperseded } from "./agent-owner.js";
import { agentIssues } from "./agent-worktree.js";
import { watchCode } from "./code-reload.js";
import { serveActiveSession } from "./active-session.js";
import { journalRequests } from "./agent-requests.js";
import { tfCore } from "./core.js";
import { githubRepo } from "./github-repo.js";

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

// tf's loop with no screen: it prints what a screen would show, each line once until it changes.
// It starts no agents yet (#544), so nothing fixes a failed main and no pass that would start one runs.
// The Claude Code mod runs the issue agents from the `agent:` lines START_AGENT and STOP_AGENT print (#805).
export const run = (cwd: string) => {
  const onError = (error: unknown) => process.stderr.write(`tf: ${message(error)}\n`);
  const last = new Map<string, string>();
  const print = (kind: string, text: string | undefined) => {
    if (last.get(kind) === text) { return; }
    last.set(kind, text ?? "");
    if (text !== undefined) { process.stdout.write(`${kind}: ${text}\n`); }
  };
  const core = tfCore({
    cwd,
    agentRequests: journalRequests(line => process.stdout.write(line)),
    screen: {
      signIn: verification => print("sign in", verification && `enter ${verification.userCode} at ${verification.verificationUri}`),
      state: (text, running) => print("main", running ? `${text} (${running} run in progress)` : text),
      warn: warning => print("warning", warning),
      // The pane machine reruns only when GitHub's open issue list changes; the Claude Code mod refreshes on this line (#670).
      issues: issues => {
        print("issues", `${issues.length} open`);
        process.stdout.write("changed: issues\n");
      },
      fail: text => print("issues", text),
      review: ({ text }) => print("review", text),
      notify: text => process.stdout.write(`${text}\n`),
    },
    agents: {
      onRed: async () => undefined,
      tendFixer: async () => undefined,
      tend: async (token, repo) => {
        const found = await agentIssues(cwd).catch((error: unknown) => {
          onError(error);
          return [];
        });
        await Promise.all(found.map(({ issue }) => closeSuperseded(gh.client(token), repo, issue).catch(onError)));
      },
      showRed: async () => undefined,
    },
  });
  githubRepo(cwd).then(serveActiveSession, onError);
  void core.show();
  // No Pi here to reload into, so the loop exits on new code and whoever started it starts it again: the mod does each refresh.
  watchCode(() => {
    process.stdout.write("tf: exiting: its code changed\n");
    // biome-ignore lint/nursery/noProcessExit: the loop's timers never end, and exiting is how it restarts on new code.
    process.exit(0);
  });
  void core.start({ closed: { onNotice: text => process.stdout.write(`notice: ${text}\n`), onBuilt: () => undefined }, onError });
};
