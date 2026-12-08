import { git } from "./implementors/action.js";

export interface Rider {
  number: number;
  head: string;
  headSha: string;
  draft: boolean;
}

const TRAIN = /^train\/(?<n>\d+)$/;

// The open train is the highest-numbered train branch on origin, read from git alone (#1727).
const openTrain = async (cwd: string) => {
  const refs = await git(cwd, "for-each-ref", "--format=%(refname:lstrip=3)", "refs/remotes/origin/train/");
  const numbers = refs.split("\n").map(ref => Number(TRAIN.exec(ref)?.groups?.n)).filter(n => n > 0);
  return numbers.length > 0 ? Math.max(...numbers) : undefined;
};

const contains = (cwd: string, tip: string, sha: string) =>
  git(cwd, "merge-base", "--is-ancestor", sha, tip).then(() => true, () => false);

// A merge that conflicts leaves no tree, and that pull request stays off the train.
const merged = async (cwd: string, tip: string, rider: Rider) => {
  const tree = await git(cwd, "merge-tree", "--write-tree", tip, rider.headSha).then(out => out.split("\n")[0], () => undefined);
  if (!tree) { return tip; }
  return git(cwd, "commit-tree", tree, "-p", tip, "-p", rider.headSha, "-m", `Merge pull request #${rider.number} from ${rider.head}`);
};

// Cuts train/1 from main when no train is open, then merges each open, non-draft pull request's head it lacks onto
// its head, in the order they were opened.
export const buildTrain = async (cwd: string, pulls: Rider[]) => {
  const riders = pulls.filter(({ draft }) => !draft).toSorted((a, b) => a.number - b.number);
  await git(cwd, "fetch", "-q", "--prune", "origin", "+refs/heads/main:refs/remotes/origin/main", "+refs/heads/train/*:refs/remotes/origin/train/*");
  for (const { head } of riders) {
    await git(cwd, "fetch", "-q", "origin", `+refs/heads/${head}:refs/remotes/origin/${head}`).catch(() => undefined);
  }
  const open = await openTrain(cwd);
  const branch = `train/${open ?? 1}`;
  const start = await git(cwd, "rev-parse", open === undefined ? "origin/main" : `origin/${branch}`);
  let tip = start;
  for (const rider of riders) {
    const known = await git(cwd, "cat-file", "-e", `${rider.headSha}^{commit}`).then(() => true, () => false);
    if (known && !(await contains(cwd, tip, rider.headSha))) { tip = await merged(cwd, tip, rider); }
  }
  if (open === undefined || tip !== start) { await git(cwd, "push", "-q", "origin", `${tip}:refs/heads/${branch}`); }
  return branch;
};
