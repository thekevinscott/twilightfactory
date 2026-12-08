import { execFile } from "node:child_process";
import { promisify } from "node:util";

export interface TrainCar {
  number: number;
  head: string;
  base: string;
}

const git = async (cwd: string, ...args: string[]) =>
  (await promisify(execFile)("git", ["-c", "user.name=tf", "-c", "user.email=tf@localhost", "-c", "commit.gpgSign=false", ...args], { cwd })).stdout.trim();

const ref = (name: string) => `refs/tf/train/${name}`;

// Builds the train in git's object store alone, oldest pull request first, so no worktree or branch moves. A head that
// doesn't merge onto the cars before it is left out, and the rest go on without it (#1734).
export const train = async (cwd: string, base: string, prs: TrainCar[]): Promise<{ holds: number[]; leftOut: number[] }> => {
  const sorted = prs.filter(pr => pr.base === base).toSorted((a, b) => a.number - b.number);
  if (sorted.length === 0) { return { holds: [], leftOut: [] }; }
  await git(cwd, "fetch", "-q", "--no-write-fetch-head", "origin", `+refs/heads/${base}:${ref("base")}`);
  // A head branch deleted since the list was read is neither in the train nor conflicted.
  const cars: TrainCar[] = [];
  for (const car of sorted) {
    const fetched = await git(cwd, "fetch", "-q", "--no-write-fetch-head", "origin", `+refs/heads/${car.head}:${ref(String(car.number))}`).then(() => true, () => false);
    if (fetched) { cars.push(car); }
  }
  let tip = await git(cwd, "rev-parse", ref("base"));
  const holds: number[] = [];
  const leftOut: number[] = [];
  for (const car of cars) {
    const head = ref(String(car.number));
    const tree = await git(cwd, "merge-tree", "--write-tree", tip, head).then(out => out.split("\n")[0], () => undefined);
    if (tree === undefined) {
      leftOut.push(car.number);
      continue;
    }
    tip = await git(cwd, "commit-tree", tree, "-p", tip, "-p", head, "-m", `Merge #${car.number}`);
    holds.push(car.number);
  }
  return { holds, leftOut };
};

export type LeftOut = () => Promise<Set<number>>;

// The open pull requests the trains leave out, built only once a machine looks; none without `merge = "train"`.
export const leftOutOnce = ({ cwd, merge }: { cwd: string; merge?: string }, open: TrainCar[]): LeftOut => {
  let built: Promise<Set<number>> | undefined;
  return () => {
    built ??= (async () => {
      if (merge !== "train") { return new Set<number>(); }
      const bases = [...new Set(open.map(({ base }) => base))];
      const trains = await Promise.all(bases.map(base => train(cwd, base, open)));
      return new Set(trains.flatMap(({ leftOut }) => leftOut));
    })();
    return built;
  };
};
