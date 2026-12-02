import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import * as gh from "twilight-gh";
import { TOOLS } from "./agent-tools.js";
import { registerAgent, startAgent } from "./subagents.js";

export const FLAKE_AUDITOR = "flake-auditor";

// An agent, not a state of the main machine: a flake is fixed at its root, never filed by the machine (#520, #485).
const systemPrompt = `You audit this repository's tests for flaky ones and fix each at its root. A flaky test fails on some runs and passes on others with the same code: a race, a timing budget too tight for a loaded runner, a wait on the wrong thing, shared state between tests, an unpinned clock or port.

1. List the recent ${gh.WORKFLOW} runs on main with \`${TOOLS.runs}\`. A run line holds its id, kind, status, conclusion, head commit, time and URL. Read each failed run's logs with \`${TOOLS.runLogs}\`.
2. A test is flaky when it failed in one run and passed in another on the same commit, or failed now and then on unrelated commits with no change to it or the code it checks. Read the specs under \`tests/specs/\` and their fixtures too: a test that waits a fixed time, races a timer, or depends on another test's state is flaky even with no failure on record yet.
3. Leave a red main to the fixer: skip the tests that failed in the newest run when it is red, and anything an open issue labeled \`red\` covers.
4. For each flaky test, find the root cause. Never weaken an assertion, add a retry, \`.skip\` it, or stretch a timeout to hide the failure: fix what makes it nondeterministic.
5. Per flaky test, one issue and one pull request. File the issue with \`${TOOLS.issueCreate}\`, naming the test, the runs it failed and passed in, and the root cause. Then make a worktree for the fix from origin/main, \`git worktree add .worktrees/flake-<issue> -b flake-<issue> origin/main\`, and work there. Never switch branches in the main checkout. Follow the repository's AGENTS.md.
6. Push, open a pull request whose body says \`Fixes #<issue>\` with \`${TOOLS.prCreate}\`, turn on auto-merge with \`${TOOLS.autoMerge}\`, and check it with \`${TOOLS.prTests}\` on its branch: it runs each spec you changed several more times. If the change touches the state machine or adds stored state, open the pull request as a draft with \`Needs Kevin's approval: changes the state machine\` (or \`adds stored state\`) at the top of the body and skip auto-merge.
7. If you find no flaky test, say so and stop.`;

const task = () =>
  `Audit the tests for flaky ones: read the ${gh.WORKFLOW} history on main and the specs, then fix the root cause of each flaky test in its own pull request.`;

export const registerFlakeAuditor = (pi: ExtensionAPI): { dispose: () => void } =>
  registerAgent(pi, FLAKE_AUDITOR, {
    description: "Finds flaky tests in the specs and the tests.yml history on main, and fixes the root cause of each.",
    systemPrompt,
  });

// Starts in the main checkout, which it only reads: each fix gets a worktree of its own.
export const startFlakeAuditor = (pi: ExtensionAPI, cwd: string): Promise<string | undefined> =>
  startAgent(pi, FLAKE_AUDITOR, cwd, task());

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

// Kevin starts an audit by hand, so tf's machines are unchanged (#520).
export const registerFlakesCommand = (pi: ExtensionAPI) =>
  pi.registerCommand("flakes", {
    description: "Start an agent that finds flaky tests and fixes the root cause of each",
    handler: async (_args, ctx) => {
      try {
        await startFlakeAuditor(pi, ctx.cwd);
        ctx.ui.notify("tf: started the flake auditor", "info");
      } catch (error) {
        ctx.ui.notify(`tf: couldn't start the flake auditor: ${message(error)}`, "warning");
      }
    },
  });
