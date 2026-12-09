import { PULL_REQUEST_STATE_FILE } from './implementors/pull-request.js';
import type { Comment, OpenPullRequest } from './pull-request-tick.js';

// A merge can add a dependency the worktree never installed (#1426).
export const REINSTALL =
  'If a merge changed a lockfile, run the `worktree_setup` command from `.twilightfactory.toml` again before you lint and typecheck, so new dependencies are installed.';

// The red issue's agent: on #1593 the fixer read "don't fix main in your PR" as its own rule and quit (#1630).
export const FIXER =
  "You are the fixer. Every failure in main's last tests run is yours to fix, whether or not your branch caused it. AGENTS.md's \"don't fix main in your PR\" is for the other agents, not you. Finish only with commits.";

const commentLines = (comments: readonly Comment[]) =>
  comments.length > 0 ? comments.map(({ body, createdAt }) => [`--- ${createdAt}`, body].join('\n')).join('\n\n') : '(none)';

const commentDir = PULL_REQUEST_STATE_FILE.replace(/\/[^/]+$/, '');

// Kevin wants main fixed in minutes, not one agent's hour (#1643).
export const FIXER_BRIEF =
  "Group the failures by cause or area and give each group to its own subagent at once, then merge their commits. Your subagents each take their own angle: each writes code, lints, typechecks and runs its specs with `tf test`, which runs them on GitHub Actions and takes vitest's args; subagents never run tests locally. Brief them so, and run yours the same way, not on this box. The fix merges only once its train's tests run passes in full, so fix every failure, main's included.";

// The failed train run that named this pull request its culprit (#1805).
const failedRunStep = (failedRun: string | undefined) =>
  failedRun
    ? "\n   A train with only this pull request in it failed its tests run; it is below. Find the cause in this pull request's changes and fix it forward, so the next run passes. Never weaken or skip a test to make it pass. Check your fix with `tf test`, which runs specs on GitHub Actions."
    : '';

const failedRunSection = (failedRun: string | undefined) =>
  failedRun ? `\n\nThe failed train run. This pull request rides a train again once you push. Every failure below is yours to fix:\n\n${failedRun}` : '';

// Agents have no GitHub access, so the prompt carries the comments and any failed run, and tf pushes the commits and posts comment.md.
export const pullRequestAgentPrompt = (
  pr: Pick<OpenPullRequest, 'number' | 'url' | 'head' | 'base'>,
  comments: readonly Comment[],
  failedRun?: string,
) => `You work on pull request #${pr.number} (${pr.url}). You are in its worktree, on its branch \`${pr.head}\`. Its base is \`${pr.base}\`.

1. Run \`git fetch origin\`, then merge \`origin/${pr.head}\` into the branch, in case it moved since your last push: \`git merge origin/${pr.head}\`. Then merge \`origin/${pr.base}\` into the branch: \`git merge origin/${pr.base}\`. Always merge it, even when \`git merge-tree\` says it merges cleanly: GitHub can call a pull request conflicting that git merges without one, and only a new head makes it look again. Never rebase. Resolve each conflict so the pull request keeps its intent and the base keeps its changes. ${REINSTALL}
2. Act on the comments below that ask for a change to the code.${failedRunStep(failedRun)}
3. Lint and typecheck if the repository has them. Do not run the test suite; CI runs it. To check a spec, prefer \`tf test <spec>\`, which runs it on GitHub Actions, to a local run.
4. Commit your work. Do not push: tf pushes your commits.
5. Nobody will answer a question. When you hit one, such as a conflict with no clear resolution, decide yourself: pick the simplest choice that fits, and commit. Flag the decision with a \`.tf/review/{hash}/comment.toml\` file from AGENTS.md (\`level\` 0 most important to 4 least), committed with the change, with one line on why. Set \`source = "pr #${pr.number}"\` and \`created\` to the time you write it.
6. Write to \`${commentDir}/comment.md\` only when there is nothing to change, such as a reply to a comment that asks a question. tf posts it on the pull request.
7. Decisions: before you finish, check your change against Kevin's decisions: the issue the pull request fixes, the AGENTS.md rules and the machine READMEs. Your hand-back needs a \`Decisions:\` section that names every decision the change touches and says whether it keeps or overrides it. An override needs a review file at \`level = 0\`, with one line on why. When it touches none, write \`None\`.${failedRunSection(failedRun)}

Comments on the pull request, oldest first:

${commentLines(comments)}`;
