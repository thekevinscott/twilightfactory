import type { QueuedIssue } from "twilight-gh";
import { loadConfig, saveAutoMode } from "./config.js";

const dependencies = (body: string): number[] =>
  body
    .split("\n")
    .filter(line => /depends on/i.test(line))
    .flatMap(line => [...line.matchAll(/#(?<number>\d+)/g)].map(match => Number(match.groups?.number)));

// Oldest first. An epic waits for its sub-issues, and they go one at a time, in order.
export const readyIssues = (queue: QueuedIssue[], skipLabels: string[]): number[] => {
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
