import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { type ConflictedPullRequest, type client, pullRequestDetails } from "twilight-gh";
import type { AgentDefinition, StartAgent } from "./agent-host.js";
import { registerAgent } from "./subagents.js";

export const CONFLICT_RESOLVER = "conflict-resolver";

const systemPrompt = `You resolve merge conflicts in an open pull request. Its branch conflicts with its base branch.

1. Work in your own worktree from the main checkout: \`git fetch origin\`, then \`git worktree add .worktrees/conflict-<number> -b conflict-<number> origin/<head branch>\`. Never switch branches in the main checkout, and never touch another worktree.
2. Merge the base: \`git merge origin/<base branch>\`. Never rebase or force-push: other agents may be working on the branch.
3. Resolve each conflict so the pull request keeps its intent and the base keeps its changes. Read both sides' commits and the pull request description (\`tf_pr_view\`) before deciding.
4. Lint and typecheck if the repository has them. Do not run the test suite; CI runs it.
5. Commit the merge and push it: \`git push origin HEAD:<head branch>\`. Leave auto-merge on.
6. If you cannot resolve a conflict with confidence, do not guess and do not push. Run \`git merge --abort\`, then comment on the pull request with \`tf_comment\` naming each conflicted file and why it needs a human.
7. When done, cd to the main checkout and remove your worktree and branch: \`git worktree remove .worktrees/conflict-<number>\`, \`git branch -D conflict-<number>\`.`;

const task = (pr: ConflictedPullRequest) =>
  `Pull request #${pr.number} (${pr.url}) conflicts with its base. Head branch: ${pr.head} at ${pr.headSha}. Base branch: ${pr.base}.`;

export const conflictResolverAgent: AgentDefinition = {
  name: CONFLICT_RESOLVER,
  description: "Merges the base into a conflicted pull request and resolves the conflicts, or comments when it cannot.",
  systemPrompt,
  model: "claude-bridge/claude-haiku-5-5",
};

export const registerConflictResolver = (pi: ExtensionAPI): { dispose: () => void } => registerAgent(pi, CONFLICT_RESOLVER, conflictResolverAgent);

export const startConflictResolver = (
  startAgent: StartAgent,
  cwd: string,
  pr: ConflictedPullRequest,
  onDone?: () => void,
): Promise<string | undefined> =>
  startAgent(CONFLICT_RESOLVER, cwd, task(pr), onDone);

const sorted = (numbers: number[]) => numbers.toSorted((a, b) => a - b).join(",");

// A draft opened for Kevin's approval starts its body with this (AGENTS.md, #444).
const NEEDS_APPROVAL = "Needs Kevin's approval";

// The issues closed by the conflicting pull requests, those closed by any open one (draft or not),
// and those closed by a draft that waits on Kevin's approval.
// Polls report every time; GitHub is asked again only when a set changes.
export const conflictedIssues = (
  github: ReturnType<typeof client>,
  repo: string,
  onIssues: (conflicted: number[], inReview: number[], awaiting: number[]) => void,
  onError: (error: unknown) => void,
) => {
  let shown: string | undefined;
  return (conflicting: number[], open: number[] = [], drafts: number[] = []) => {
    const key = `${sorted(conflicting)}|${sorted(open)}|${sorted(drafts)}`;
    if (key === shown) { return; }
    shown = key;
    const pulls = [...new Set([...conflicting, ...open, ...drafts])];
    pullRequestDetails(github, repo, pulls).then(details => {
      if (key !== shown) { return; }
      const conflicted = details.filter(pr => conflicting.includes(pr.number)).flatMap(pr => pr.closes);
      const awaiting = details
        .filter(pr => drafts.includes(pr.number) && pr.body.trimStart().startsWith(NEEDS_APPROVAL))
        .flatMap(pr => pr.closes);
      onIssues(conflicted, details.flatMap(pr => pr.closes), awaiting);
    }, onError);
  };
};
