import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { AgentState } from "twilight-agent-machine";
import * as gh from "twilight-gh";
import type { Implementor } from "twilight-state-machine";
import { agentWorktree, ensureWorktree } from "../agent-worktree.js";
import { type Action, type GitHub, nothing } from "./action.js";

export const COMPLETE_LABEL = "complete";
const COMMENT_MARKER = "<!-- tf:agent-comment -->";

// The parameters the issue and pull request machines enter the agent machine with (agent/README.md).
export interface AgentTarget {
  github: GitHub;
  repo: string;
  cwd: string;
  // The issue or pull request the agent works for.
  number: number;
  // The worktree is .worktrees/<branch>; a new branch starts from origin/<from>.
  branch: string;
  from: string;
  // Relative to the worktree.
  stateFile: string;
  // Starts the agent through the wrapper that keeps the state file.
  launch: (dir: string, stateFile: string) => Promise<void>;
  deliver: (dir: string) => Promise<void>;
  keepStateFile: boolean;
}

const readState = async (file: string) => JSON.parse(await readFile(file, "utf8")) as Record<string, unknown> & { tries?: number };

const writeState = async (file: string, state: object) => {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(state)}\n`);
};

export const agentImplementor = (target: AgentTarget): Implementor<AgentState, Action> => {
  const { github, repo, number } = target;
  const where = async () => {
    const dir = await agentWorktree(target.cwd, target.branch);
    const stateFile = path.join(dir, target.stateFile);
    return { dir, stateFile, comment: path.join(path.dirname(stateFile), "comment.md") };
  };
  return {
    CREATE_WORKTREE: async () => {
      const { dir, stateFile } = await where();
      await ensureWorktree(target.cwd, dir, target.branch, target.from);
      // Ignored from inside, so tf needs no entry in each repo's .gitignore.
      await mkdir(path.join(dir, ".state"), { recursive: true });
      await writeFile(path.join(dir, ".state", ".gitignore"), "*\n");
      await writeState(stateFile, { state: "not-started", tries: 0 });
    },
    // Counted before the launch, so the wrapper's own writes come after it.
    START_AGENT: async () => {
      const { dir, stateFile, comment } = await where();
      await gh.removeLabel(github, repo, number, COMPLETE_LABEL);
      await rm(comment, { force: true });
      const state = await readState(stateFile);
      await writeState(stateFile, { ...state, tries: (state.tries ?? 0) + 1 });
      await target.launch(dir, stateFile);
    },
    WAIT: nothing,
    // Labeled complete even with no comment.md, or the machine would post again on every tick.
    COMMENT: async () => {
      const { comment } = await where();
      const body = await readFile(comment, "utf8").catch(() => "The agent finished with no commits and nothing to say.");
      await gh.commentOnIssue(github, repo, number, `${body.trim()}\n\n${COMMENT_MARKER}`);
      await gh.addLabel(github, repo, number, COMPLETE_LABEL);
    },
    DELIVER: async () => {
      const { dir, stateFile } = await where();
      await target.deliver(dir);
      if (!target.keepStateFile) { await rm(stateFile, { force: true }); }
    },
  };
};
