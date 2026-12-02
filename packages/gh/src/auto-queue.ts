import type { Octokit } from "@octokit/rest";
import { RED_LABEL } from "./index.js";

type ApiIssue = Awaited<ReturnType<Octokit["rest"]["issues"]["listForRepo"]>>["data"][number];

export interface AutoQueue {
  // Open issues an agent may start on, oldest first.
  ready: number[];
  // Open issues held back until the open issues they wait on close.
  waiting: { number: number; on: number[] }[];
}

const split = (repo: string) => {
  const [owner = "", name = ""] = repo.split("/");
  return { owner, repo: name };
};

const DEPENDS_ON = /depends on #(?<number>\d+)/giu;

const labelNames = (issue: Pick<ApiIssue, "labels">) => issue.labels.map(label => (typeof label === "string" ? label : (label.name ?? "")));

const dependencies = (issue: ApiIssue) => [...(issue.body ?? "").matchAll(DEPENDS_ON)].map(match => Number(match.groups?.number));

// Each sub-issue after the first still open waits on the open one before it.
const inOrder = (subs: { number: number }[]) => subs.slice(1).map((sub, index) => [sub.number, subs[index]?.number ?? 0] as const);

// What auto mode may dispatch (#306). Ordering only follows what the issues say: an epic's sub-issues run one at a time
// in the epic's order, and "depends on #N" waits for #N to close. Anything else is not guessed at.
// Epics, pull requests, red issues (the fixer's) and issues with a skipped label are never dispatched.
export const autoQueue = async (github: Octokit, repo: string, skipLabels: string[]): Promise<AutoQueue> => {
  const { data } = await github.rest.issues.listForRepo({ ...split(repo), state: "open", per_page: 100 });
  const open = data.filter(issue => !issue.pull_request && issue.closed_at === null);
  const openNumbers = new Set(open.map(issue => issue.number));
  const skipped = (issue: Pick<ApiIssue, "labels">) => labelNames(issue).some(name => name === RED_LABEL || skipLabels.includes(name));
  const epics = open.filter(issue => (issue.sub_issues_summary?.total ?? 0) > 0);
  const subLists = await Promise.all(
    epics.map(async epic => (await github.rest.issues.listSubIssues({ ...split(repo), issue_number: epic.number, per_page: 100 })).data),
  );
  const edges = [
    ...subLists.flatMap(subs => inOrder(subs.filter(sub => openNumbers.has(sub.number) && !skipped(sub)))),
    ...open.flatMap(issue => dependencies(issue).map(on => [issue.number, on] as const)),
  ].filter(([number, on]) => openNumbers.has(on) && on !== number);
  const waitsOn = new Map<number, number[]>();
  for (const [number, on] of edges) { waitsOn.set(number, [...(waitsOn.get(number) ?? []), on]); }
  const candidates = open
    .filter(issue => !(skipped(issue) || epics.includes(issue)))
    .map(issue => issue.number)
    .sort((a, b) => a - b);
  return {
    ready: candidates.filter(number => !waitsOn.has(number)),
    waiting: candidates.flatMap(number => {
      const on = waitsOn.get(number);
      return on ? [{ number, on }] : [];
    }),
  };
};
