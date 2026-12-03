import { PULL_REQUEST_STATE_FILE } from "./implementors/pull-request.js";
import type { Comment, OpenPullRequest } from "./pull-request-tick.js";

const commentLines = (comments: readonly Comment[]) =>
  comments.length > 0 ? comments.map(({ body, createdAt }) => [`--- ${createdAt}`, body].join("\n")).join("\n\n") : "(none)";

const commentDir = PULL_REQUEST_STATE_FILE.replace(/\/[^/]+$/, "");

// Agents have no GitHub access, so the prompt carries the comments, and tf pushes the commits and posts comment.md.
export const pullRequestAgentPrompt = (pr: Pick<OpenPullRequest, "number" | "url" | "head" | "base">, comments: readonly Comment[]) => `You work on pull request #${pr.number} (${pr.url}). You are in its worktree, on its branch \`${pr.head}\`. Its base is \`${pr.base}\`.

1. Run \`git fetch origin\`, then merge \`origin/${pr.base}\` into the branch: \`git merge origin/${pr.base}\`. Always merge it, even when \`git merge-tree\` says it merges cleanly: GitHub can call a pull request conflicting that git merges without one, and only a new head makes it look again. Never rebase. Resolve each conflict so the pull request keeps its intent and the base keeps its changes.
2. Act on the comments below that ask for a change to the code.
3. Lint and typecheck if the repository has them. Do not run the test suite; CI runs it.
4. Commit your work. Do not push: tf pushes your commits.
5. If you have something to tell the reviewers, such as a conflict you could not resolve with confidence (then \`git merge --abort\`) or an answer to a question, write it to \`${commentDir}/comment.md\`. tf posts it on the pull request.

Comments on the pull request, oldest first:

${commentLines(comments)}`;
