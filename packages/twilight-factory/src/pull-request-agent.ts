import { PULL_REQUEST_STATE_FILE } from "./implementors/pull-request.js";
import type { Comment, OpenPullRequest } from "./pull-request-tick.js";

const commentLines = (comments: readonly Comment[]) =>
  comments.length > 0 ? comments.map(({ body, createdAt }) => [`--- ${createdAt}`, body].join("\n")).join("\n\n") : "(none)";

const commentDir = PULL_REQUEST_STATE_FILE.replace(/\/[^/]+$/, "");

const failedRunStep = (failedRun: string | undefined) =>
  failedRun
    ? "\n   The pull request's own tests run failed; it is below. Find the cause in the code and fix it forward, so the next run passes. Never weaken or skip a test to make it pass."
    : "";

const failedRunSection = (failedRun: string | undefined) => (failedRun ? `\n\nThe failed tests run:\n\n${failedRun}` : "");

// Agents have no GitHub access, so the prompt carries the comments and any failed run, and tf pushes the commits and posts comment.md.
export const pullRequestAgentPrompt = (
  pr: Pick<OpenPullRequest, "number" | "url" | "head" | "base">,
  comments: readonly Comment[],
  failedRun?: string,
) => `You work on pull request #${pr.number} (${pr.url}). You are in its worktree, on its branch \`${pr.head}\`. Its base is \`${pr.base}\`.

1. Run \`git fetch origin\`, then merge \`origin/${pr.head}\` into the branch, in case it moved since your last push: \`git merge origin/${pr.head}\`. Then merge \`origin/${pr.base}\` into the branch: \`git merge origin/${pr.base}\`. Always merge it, even when \`git merge-tree\` says it merges cleanly: GitHub can call a pull request conflicting that git merges without one, and only a new head makes it look again. Never rebase. Resolve each conflict so the pull request keeps its intent and the base keeps its changes.
2. Act on the comments below that ask for a change to the code.${failedRunStep(failedRun)}
3. Lint and typecheck if the repository has them. Do not run the test suite; CI runs it.
4. Commit your work. Do not push: tf pushes your commits.
5. If you have something to tell the reviewers, such as a conflict you could not resolve with confidence (then \`git merge --abort\`) or an answer to a question, write it to \`${commentDir}/comment.md\`. tf posts it on the pull request.${failedRunSection(failedRun)}

Comments on the pull request, oldest first:

${commentLines(comments)}`;
