import { machineDiagrams } from "../machine-diagrams.js";
import { git } from "./action.js";

// Branches from before #1207 may still carry this line; it never reaches a PR body.
const APPROVAL_PREFIX = "Needs Kevin's approval:";

const MERMAID = /^\s*```mermaid\s*$[\s\S]*?^\s*```\s*$/gm;
const DIAGRAM_HEADING = /^#*\s*(?:After|Before)\s*:?$/i;

// Diagrams in a commit body go stale once the machine is reworked; they come only from the current diff (#1188).
const summary = (body: string) =>
  body
    .replace(MERMAID, "")
    .split("\n")
    .filter(line => !(line.trimStart().startsWith(APPROVAL_PREFIX) || DIAGRAM_HEADING.test(line.trim())))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

const bodies = async (dir: string, ...range: string[]) =>
  (await git(dir, "log", "--no-merges", "--format=%x00%b", ...range)).split("\0").map(summary).filter(Boolean);

// The agent writes what changed and why as the first body of the commits it delivers (#251), so a rework brings its
// own summary (#1188). Must run before the push: unpushed commits are this delivery's. Without one, the newest body on
// the branch stands in, then the subjects.
const latestSummary = async (dir: string) =>
  (await bodies(dir, "--reverse", "HEAD", "--not", "--remotes=origin"))[0] ?? (await bodies(dir, "origin/main..HEAD"))[0];

// The body of the issue's PR, built from its branch each time tf pushes it.
export const pullRequestBody = async (dir: string, issue: number) => {
  const subjects = (await latestSummary(dir)) || (await git(dir, "log", "--format=%s", "origin/main..HEAD"));
  return [subjects, await machineDiagrams(dir), `Fixes #${issue}`].filter(Boolean).join("\n\n");
};
