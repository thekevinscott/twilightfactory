import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import * as gh from "twilight-gh";
import type { ConflictedPullRequest } from "twilight-gh";
import { agentOwner } from "./agent-owner.js";
import { agentWorktree, dropWorktree, ensureDetachedWorktree } from "./agent-worktree.js";
import { registerAgent } from "./subagents.js";
import { worktrees } from "./worktrees.js";

export const CONFLICT_RESOLVER = "conflict-resolver";

const systemPrompt = `You resolve merge conflicts in an open pull request. Its branch conflicts with its base branch.

1. You start in your own worktree, \`.worktrees/conflict-<number>\`. Work there. Never switch branches in the main checkout, and never touch another worktree. Check out the pull request's branch first: \`git fetch origin\`, then \`git checkout -B conflict-<number> origin/<head branch>\`.
2. Merge the base: \`git merge origin/<base branch>\`. Never rebase or force-push: other agents may be working on the branch.
3. Resolve each conflict so the pull request keeps its intent and the base keeps its changes. Read both sides' commits and the pull request description (\`tf_pr_view\`) before deciding.
4. Lint and typecheck if the repository has them. Do not run the test suite; CI runs it.
5. Commit the merge and push it: \`git push origin HEAD:<head branch>\`. Leave auto-merge on.
6. If you cannot resolve a conflict with confidence, do not guess and do not push. Run \`git merge --abort\`, then comment on the pull request with \`tf_comment\` naming each conflicted file and why it needs a human.
7. Stop there. tf removes your worktree once you have stopped.`;

const task = (pr: ConflictedPullRequest) =>
  `Pull request #${pr.number} (${pr.url}) conflicts with its base. Head branch: ${pr.head} at ${pr.headSha}. Base branch: ${pr.base}.`;

export const registerConflictResolver = (pi: ExtensionAPI): { dispose: () => void } =>
  registerAgent(pi, CONFLICT_RESOLVER, {
    description: "Merges the base into a conflicted pull request and resolves the conflicts, or comments when it cannot.",
    systemPrompt,
    model: "claude-bridge/claude-haiku-5-5",
  });

type GitHub = ReturnType<typeof gh.client>;

// tf's comment on a pull request when it starts a resolver at a head, so no later pass or restart starts another there.
const marker = (sha: string) => `<!-- tf:conflict ${sha} -->`;

const NAME = /^conflict-(?<number>\d+)$/;
const branchOf = (number: number) => `conflict-${number}`;

// A pull request has a resolver while tf's worktree .worktrees/conflict-<N> exists.
const resolverWorktrees = async (cwd: string) => {
  const root = path.dirname(await agentWorktree(cwd, branchOf(0)));
  return (await worktrees(cwd)).flatMap(({ path: dir }) => {
    const number = Number(path.basename(dir).match(NAME)?.groups?.number);
    return number && path.dirname(dir) === root ? [{ number, dir }] : [];
  });
};

// Each pass reads the open pull requests and the resolver worktrees and acts on what they say now:
// a worktree with no process in it goes, and a dirty head with no marker gets a resolver.
// What it keeps is for the screen only: the issues closed by the conflicted pull requests, by those being resolved,
// and by any other open pull request (🔀, re-read only when the set of open pull requests changes).
export const conflictResolvers = (pi: ExtensionAPI, onChange: () => void) => {
  const owner = agentOwner(pi, CONFLICT_RESOLVER, () => onChange());
  let conflicted = new Map<number, number[]>();
  let resolving = new Map<number, number[]>();
  let inReview: number[] = [];
  let reviewKey: string | undefined;
  let pass: Promise<void> | undefined;
  const closes = async (github: GitHub, repo: string, numbers: number[]) =>
    new Map(await Promise.all(numbers.map(async number => [number, resolving.get(number) ?? (await gh.closingIssues(github, repo, number))] as const)));
  const tend = async (cwd: string, github: GitHub, repo: string, onStarted: (pr: ConflictedPullRequest) => void) => {
    const open = await gh.openMergeability(github, repo);
    const live: number[] = [];
    const found = await resolverWorktrees(cwd);
    for (const { number, dir } of found) {
      if (await owner.atWork(dir)) {
        live.push(number);
      } else {
        await dropWorktree(cwd, dir, branchOf(number));
      }
    }
    for (const { pr, state } of open) {
      if (state !== "dirty" || live.includes(pr.number)) { continue; }
      const comments = await gh.issueComments(github, repo, pr.number);
      if (comments.some(body => body.includes(marker(pr.headSha)))) { continue; }
      // Marked first, so a crash between the two never starts a second resolver at this head.
      await gh.commentOnIssue(github, repo, pr.number, `tf started the conflict resolver on this pull request at ${pr.headSha}.\n\n${marker(pr.headSha)}`);
      const dir = await agentWorktree(cwd, branchOf(pr.number));
      await ensureDetachedWorktree(cwd, dir);
      live.push(pr.number);
      await owner.launch(dir, task(pr));
      onStarted(pr);
    }
    resolving = await closes(github, repo, live);
    onChange();
    // While GitHub computes a pull request's mergeability, the pane keeps what it showed last.
    const dirty = open.filter(({ pr, state }) => state === "dirty" || (state === "unknown" && conflicted.has(pr.number))).map(({ pr }) => pr.number);
    conflicted = new Map((await gh.pullRequestDetails(github, repo, dirty)).map(detail => [detail.number, detail.closes]));
    onChange();
    const numbers = open.map(({ pr }) => pr.number);
    const key = [...numbers].sort((a, b) => a - b).join(",");
    if (key !== reviewKey) {
      inReview = (await gh.pullRequestDetails(github, repo, numbers)).flatMap(detail => detail.closes);
      reviewKey = key;
      onChange();
    }
  };
  return {
    conflicted: () => [...conflicted.values()].flat(),
    inReview: () => inReview,
    working: () => [...resolving.values()].flat(),
    // Each pull request with a resolver at work, and the issues it closes.
    resolving: () => [...resolving],
    tend: (cwd: string, github: GitHub, repo: string, onStarted: (pr: ConflictedPullRequest) => void) => {
      pass ??= tend(cwd, github, repo, onStarted).finally(() => {
        pass = undefined;
      });
      return pass;
    },
  };
};
