import { machineDiagrams } from "../machine-diagrams.js";
import { git } from "./action.js";

const APPROVAL_PREFIX = "Needs Kevin's approval:";

// A state machine or stored state change opens as a draft with auto-merge off, so it waits on Kevin (AGENTS.md).
const needsApproval = async (dir: string) =>
  (await git(dir, "log", "--format=%B", "origin/main..HEAD")).split("\n").map(line => line.trim()).find(line => line.startsWith(APPROVAL_PREFIX));

// The agent writes what changed and why as its first commit's body (#251); without one, the subjects stand in.
const firstCommitBody = async (dir: string) => {
  const [first] = (await git(dir, "rev-list", "--reverse", "origin/main..HEAD")).split("\n");
  if (!first) { return ""; }
  return (await git(dir, "log", "-1", "--format=%b", first)).split("\n").filter(line => !line.trimStart().startsWith(APPROVAL_PREFIX)).join("\n").trim();
};

// The body of the issue's PR, built from its branch each time tf pushes it.
export const pullRequestBody = async (dir: string, issue: number) => {
  const subjects = (await firstCommitBody(dir)) || (await git(dir, "log", "--format=%s", "origin/main..HEAD"));
  const approval = await needsApproval(dir);
  const diagrams = approval ? await machineDiagrams(dir) : "";
  const summary = [subjects, diagrams, `Fixes #${issue}`].filter(Boolean).join("\n\n");
  return { body: approval ? `${approval}\n\n${summary}` : summary, approval };
};
