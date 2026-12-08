import { PULL_REQUEST_STATE_FILE } from './implementors/pull-request.js';
import type { Comment, OpenPullRequest } from './pull-request-tick.js';

// A merge can add a dependency the worktree never installed (#1426).
export const REINSTALL =
  'If a merge changed a lockfile, run the `worktree_setup` command from `.twilightfactory.toml` again before you lint and typecheck, so new dependencies are installed.';

// The red issue's agent and its run-ci pull request's agent: on #1593 the fixer read "don't fix main in your PR" as its own rule and quit (#1630).
export const FIXER =
  "You are the fixer. Every failure in main's last tests run is yours to fix, whether or not your branch caused it. AGENTS.md's \"don't fix main in your PR\" is for the other agents, not you. Finish only with commits.";

const commentLines = (comments: readonly Comment[]) =>
  comments.length > 0 ? comments.map(({ body, createdAt }) => [`--- ${createdAt}`, body].join('\n')).join('\n\n') : '(none)';

const commentDir = PULL_REQUEST_STATE_FILE.replace(/\/[^/]+$/, '');

// Kevin wants main fixed in minutes, not one agent's hour (#1643).
export const FIXER_BRIEF =
  "Group the failures by cause or area and give each group to its own subagent at once, then merge their commits. Your subagents each take their own angle: each writes code, lints, typechecks and runs its specs with `tf test`, which runs them on GitHub Actions and takes vitest's args; subagents never run tests locally. Brief them so, and run yours the same way, not on this box. The fix merges only once its own tests run passes in full (#1701), so fix every failure, main's included. Leave the test harness alone (`.github/workflows/tests.yml`, `.github/actions/setup-tests/`, `tests/docker/`, `tests/vitest.config.ts`): the gate refuses a fix that changes it, since its own run would judge it.";

const failedRunStep = (failedRun: string | undefined, train: boolean) => {
  if (failedRun && train) {
    return "\n   A train with only this pull request in it failed its tests run; it is below. Find the cause in this pull request's changes and fix it forward, so the next run passes. Never weaken or skip a test to make it pass. Check your fix with `tf test`, which runs specs on GitHub Actions.";
  }
  return failedRun
    ? `\n   The pull request's own tests run failed; it is below. Find the cause in the code and fix it forward, so the next run passes. Never weaken or skip a test to make it pass. ${FIXER_BRIEF}`
    : '';
};

const fixerOpening = (runCi: boolean | undefined) => (runCi ? `${FIXER}\n\n` : '');

// The fixer finishes only with commits or a blocker: a comment.md exit let it rest while main failed (#1663).
const exitStep = (runCi: boolean | undefined) =>
  runCi
    ? `6. Never stop with no commits while main fails; find the cause and fix it forward. If another issue must land first, or a tool call you need is refused, write \`#N\` for that issue, or a title line and a body for tf to file, to \`${commentDir}/blocked-by.md\`. tf starts you again until a fix is committed.`
    : `6. Write to \`${commentDir}/comment.md\` only when there is nothing to change, such as a reply to a comment that asks a question. tf posts it on the pull request.`;

const failedRunSection = (failedRun: string | undefined, train: boolean) => {
  if (failedRun && train) {
    return `\n\nThe failed train run. This pull request rides a train again once you push. Every failure below is yours to fix:\n\n${failedRun}`;
  }
  return failedRun ? `\n\nThis pull request merges only once this run passes in full. Every failure below is yours to fix:\n\n${failedRun}` : '';
};

// The gate refuses a run-ci head that changes the test harness without running it, so only removing that change moves
// it forward (#1794).
const harnessStep = (refusal: string | undefined, base: string) =>
  refusal
    ? `\n   "Main is green" refused this head without running its tests: a run-ci pull request can't change the files that decide which tests run, since its own run would then judge it (#1718). Its reason is below. Move the test-harness change out of this pull request: restore each file it names to its copy on \`origin/${base}\`, and commit. Flag what you took out with a review file at \`level = 1\`, so it lands on its own once main is green.`
    : '';

const harnessSection = (refusal: string | undefined) => (refusal ? `\n\nThe gate's reason:\n\n${refusal}` : '');

// Agents have no GitHub access, so the prompt carries the comments and any failed run, and tf pushes the commits and posts comment.md.
export const pullRequestAgentPrompt = (
  pr: Pick<OpenPullRequest, 'number' | 'url' | 'head' | 'base'> & { runCi?: boolean },
  comments: readonly Comment[],
  failedRun?: string,
  // The run is a failed train's that named it the culprit (#1805), not its own.
  train = false,
  harnessRefusal?: string,
) => `${fixerOpening(pr.runCi)}You work on pull request #${pr.number} (${pr.url}). You are in its worktree, on its branch \`${pr.head}\`. Its base is \`${pr.base}\`.

1. Run \`git fetch origin\`, then merge \`origin/${pr.head}\` into the branch, in case it moved since your last push: \`git merge origin/${pr.head}\`. Then merge \`origin/${pr.base}\` into the branch: \`git merge origin/${pr.base}\`. Always merge it, even when \`git merge-tree\` says it merges cleanly: GitHub can call a pull request conflicting that git merges without one, and only a new head makes it look again. Never rebase. Resolve each conflict so the pull request keeps its intent and the base keeps its changes. ${REINSTALL}
2. Act on the comments below that ask for a change to the code.${failedRunStep(failedRun, train)}${harnessStep(harnessRefusal, pr.base)}
3. Lint and typecheck if the repository has them. Do not run the test suite; CI runs it. To check a spec, prefer \`tf test <spec>\`, which runs it on GitHub Actions, to a local run.
4. Commit your work. Do not push: tf pushes your commits.
5. Nobody will answer a question. When you hit one, such as a conflict with no clear resolution, decide yourself: pick the simplest choice that fits, and commit. Flag the decision with a \`.tf/review/{hash}/comment.toml\` file from AGENTS.md (\`level\` 0 most important to 4 least), committed with the change, with one line on why. Set \`source = "pr #${pr.number}"\` and \`created\` to the time you write it.
${exitStep(pr.runCi)}
7. Decisions: before you finish, check your change against Kevin's decisions: the issue the pull request fixes, the AGENTS.md rules and the machine READMEs. Your hand-back needs a \`Decisions:\` section that names every decision the change touches and says whether it keeps or overrides it. An override needs a review file at \`level = 0\`, with one line on why. When it touches none, write \`None\`.${failedRunSection(failedRun, train)}${harnessSection(harnessRefusal)}

Comments on the pull request, oldest first:

${commentLines(comments)}`;
