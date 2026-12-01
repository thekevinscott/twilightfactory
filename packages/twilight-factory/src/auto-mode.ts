import * as gh from "twilight-gh";
import { type Config, loadConfig, saveAutoMode } from "./config.js";

const dependencies = (body: string): number[] =>
  body
    .split("\n")
    .filter(line => /depends on/i.test(line))
    .flatMap(line => [...line.matchAll(/#(?<number>\d+)/g)].map(match => Number(match.groups?.number)));

// Oldest first. An epic waits for its sub-issues, and they go one at a time, in order.
export const readyIssues = (queue: gh.QueuedIssue[], skipLabels: string[]): number[] => {
  const open = new Set(queue.map(issue => issue.number));
  const later = new Set(queue.flatMap(issue => issue.subIssues?.slice(1) ?? []));
  return queue
    .filter(
      issue =>
        issue.subIssues === undefined &&
        !later.has(issue.number) &&
        issue.labels.every(label => !skipLabels.includes(label)) &&
        dependencies(issue.body).every(number => !open.has(number)),
    )
    .map(issue => issue.number)
    .sort((a, b) => a - b);
};

export const autoToggle = (cwd: string, onChange: () => void) => ({
  on: async () => (await loadConfig(cwd)).agents.auto,
  set: async (on: boolean) => {
    await saveAutoMode(cwd, on);
    onChange();
  },
});

interface Dispatcher {
  working: () => number[];
  has: (issue: number) => boolean;
  dispatch: (cwd: string, repo: string, issue: number) => Promise<void>;
}

// Refreshes overlap, so one pass at a time keeps the cap.
export const autoMode = (agents: Dispatcher) => {
  let busy = false;
  return async (cwd: string, github: ReturnType<typeof gh.client>, repo: string, { auto, max, skip_labels }: Config["agents"]) => {
    if (!auto || busy) { return; }
    busy = true;
    try {
      const ready = readyIssues(await gh.issueQueue(github, repo), skip_labels).filter(issue => !agents.has(issue));
      const starting = ready.slice(0, Math.max(0, max - agents.working().length));
      for (const issue of starting) {
        await agents.dispatch(cwd, repo, issue);
      }
    } finally {
      busy = false;
    }
  };
};
