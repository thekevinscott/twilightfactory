import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import * as gh from "twilight-gh";
import { type ConflictedPullRequest, type client, NEEDS_APPROVAL, pullRequestDetails } from "twilight-gh";
import type { StartAgent } from "./agent-host.js";
import { agentOwner } from "./agent-owner.js";
import { agentWorktree, dropWorktree, ensureDetachedWorktree } from "./agent-worktree.js";
import { registerAgent } from "./subagents.js";
import { worktrees } from "./worktrees.js";

export const CONFLICT_RESOLVER = "conflict-resolver";

// Pi's resolvers start in the worktree tf made for them and leave it to tf. Claude Code's reuse the pull request's
// own worktree, so an issue's pull request is resolved in .worktrees/issue-<N> (#701); tf sweeps it after the merge.
const ownWorktree = (head: string) => ({
  start: `Work in the pull request's own worktree, \`.worktrees/${head}\` on branch \`${head}\`. If it exists, cd there and run \`git fetch origin\`; never discard uncommitted changes in it. If it does not, from the main checkout run \`git fetch origin\`, then \`git worktree add -B ${head} .worktrees/${head} origin/${head}\` and cd there. Then \`git merge --ff-only origin/${head}\`.`,
  end: "Stop there and leave the worktree in place: tf removes it once the pull request merges.",
});
const TF_WORKTREE = {
  start: "You start in your own worktree, `.worktrees/conflict-<number>`. Work there. Check out the pull request's branch first: `git fetch origin`, then `git checkout -B conflict-<number> origin/<head branch>`.",
  end: "Stop there. tf removes your worktree once you have stopped.",
};

// Pi's agents read and comment through tf's tools; Claude Code's subagents through gh.
const prompt = (view: string, comment: string, worktree: { start: string; end: string }) => `You resolve merge conflicts in an open pull request. Its branch conflicts with its base branch.

1. ${worktree.start} Never switch branches in the main checkout, and never touch another worktree.
2. Merge the base: \`git merge origin/<base branch>\`. Never rebase or force-push: other agents may be working on the branch.
3. Resolve each conflict so the pull request keeps its intent and the base keeps its changes. Read both sides' commits and the pull request description (${view}) before deciding.
4. Lint and typecheck if the repository has them. Do not run the test suite; CI runs it.
5. Commit the merge and push it: \`git push origin HEAD:<head branch>\`. Leave auto-merge on.
6. If you cannot resolve a conflict with confidence, do not guess and do not push. Run \`git merge --abort\`, then comment on the pull request with ${comment} naming each conflicted file and why it needs a human.
7. ${worktree.end}`;

const systemPrompt = prompt("`tf_pr_view`", "`tf_comment`", TF_WORKTREE);

const task = (pr: ConflictedPullRequest) =>
  `Pull request #${pr.number} (${pr.url}) conflicts with its base. Head branch: ${pr.head} at ${pr.headSha}. Base branch: ${pr.base}.`;

// The whole task for a Claude Code subagent, which has no system prompt of tf's.
export const claudeCodeResolverTask = (pr: ConflictedPullRequest) => {
  const command = (name: string) => `\`gh pr ${name} ${pr.number}\``;
  return `${prompt(command("view"), command("comment"), ownWorktree(pr.head))}\n\n${task(pr)}`;
};

export const registerConflictResolver = (pi: ExtensionAPI): { dispose: () => void } =>
  registerAgent(pi, CONFLICT_RESOLVER, {
    description: "Merges the base into a conflicted pull request and resolves the conflicts, or comments when it cannot.",
    systemPrompt,
    model: "claude-bridge/claude-haiku-5-5",
  });

type GitHub = ReturnType<typeof gh.client>;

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

// A resolver is at work while a process has its cwd in its worktree, so a restart picks it up again.
// Each pass removes the worktrees with none. What it keeps is for the screen only: the pull requests the last pass
// found a resolver on, and the issues each closes.
export const conflictResolvers = (startAgent: StartAgent, onChange: () => void) => {
  const owner = agentOwner(startAgent, CONFLICT_RESOLVER, () => onChange());
  let live: number[] = [];
  const closes = new Map<number, number[]>();
  const show = async (github: GitHub, repo: string) => {
    for (const number of closes.keys()) {
      if (!live.includes(number)) { closes.delete(number); }
    }
    const unknown = live.filter(number => !closes.has(number));
    for (const number of unknown) { closes.set(number, await gh.closingIssues(github, repo, number)); }
    onChange();
  };
  return {
    start: async (cwd: string, github: GitHub, repo: string, pr: ConflictedPullRequest) => {
      await owner.once(branchOf(pr.number), async () => {
        const dir = await agentWorktree(cwd, branchOf(pr.number));
        await ensureDetachedWorktree(cwd, dir);
        await owner.launch(dir, task(pr));
      });
      live = [...new Set([...live, pr.number])];
      await show(github, repo);
    },
    tend: async (cwd: string, github: GitHub, repo: string) => {
      const found: number[] = [];
      const dirs = await resolverWorktrees(cwd);
      for (const { number, dir } of dirs) {
        const atWork = await owner.once(branchOf(number), async () => {
          if (await owner.atWork(dir)) { return true; }
          await dropWorktree(cwd, dir, branchOf(number));
          return false;
        });
        // Undefined while a start holds it.
        if (atWork !== false) { found.push(number); }
      }
      live = found;
      await show(github, repo);
    },
    working: () => live.flatMap(number => closes.get(number) ?? []),
    // Each pull request with a resolver at work, and the issues it closes.
    resolving: () => live.map(number => [number, closes.get(number) ?? []] as const),
  };
};

const sorted = (numbers: number[]) => numbers.toSorted((a, b) => a - b).join(",");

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
