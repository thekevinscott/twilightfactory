import { machineDiagrams } from "../machine-diagrams.js";
import { git } from "./action.js";

const APPROVAL_PREFIX = "Needs Kevin's approval:";

const MACHINE_SOURCE = /^packages\/state-machines\/[^/]+\/src\/(?!.*\.test\.ts$)/;
const TEST_FILE = /(?:^|\/)tests?\/|\.test\.ts$/;
const WRITES = /\b(?:writeFile|writeFileSync|appendFile|appendFileSync|writeState)\(/;

const branchDiff = async (dir: string) => {
  const base = await git(dir, "merge-base", "origin/main", "HEAD");
  const files = (await git(dir, "diff", "--name-only", base, "HEAD")).split("\n").filter(Boolean);
  return { base, files };
};

const changesMachine = async (dir: string) => {
  const { files } = await branchDiff(dir);
  return files.some(file => MACHINE_SOURCE.test(file)) || (await machineDiagrams(dir)) !== "";
};

const writesState = async (dir: string) => {
  const { base, files } = await branchDiff(dir);
  const source = files.filter(file => !TEST_FILE.test(file));
  if (source.length === 0) { return false; }
  const diff = await git(dir, "diff", "-U0", base, "HEAD", "--", ...source);
  return diff.split("\n").some(line => line.startsWith("+") && !line.startsWith("+++") && WRITES.test(line));
};

// The commit line says what needs Kevin, and the branch's diff says whether it still does: commits can't be rewritten
// once pushed, so a rework that drops the change leaves the line behind (#1189).
const stillHolds = (dir: string, line: string) => {
  if (line.includes("state machine")) { return changesMachine(dir); }
  if (line.includes("stored state")) { return writesState(dir); }
  return Promise.resolve(true);
};

// A state machine or stored state change opens as a draft with auto-merge off, so it waits on Kevin (AGENTS.md).
export const needsApproval = async (dir: string) => {
  const lines = (await git(dir, "log", "--format=%B", "origin/main..HEAD")).split("\n").map(line => line.trim()).filter(line => line.startsWith(APPROVAL_PREFIX));
  for (const line of lines) {
    if (await stillHolds(dir, line)) { return line; }
  }
};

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
  const approval = await needsApproval(dir);
  const diagrams = approval ? await machineDiagrams(dir) : "";
  const body = [subjects, diagrams, `Fixes #${issue}`].filter(Boolean).join("\n\n");
  return { body: approval ? `${approval}\n\n${body}` : body, approval };
};
