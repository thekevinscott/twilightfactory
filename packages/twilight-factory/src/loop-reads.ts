import type { IssueQuery } from './issue-backend.js';

// What the loop reads with its own client, so `tf state` and `tf status` cost no reads of their own (#1158).
export interface LoopReads {
  state: () => Promise<object>;
  status: () => Promise<string[]>;
  issue?: (number: number) => Promise<object>;
  // One issue's, pull request's or agent's machine as the loop runs it, for the review site's state diagrams (#2535, #2705).
  machine?: (query: URLSearchParams) => Promise<object>;
  // `tf issue list`, through the issue backend the loop's client reads (#2662).
  issues?: (query: IssueQuery) => Promise<object>;
  // The loop's first read. The socket listens before it ends, so state and issue wait for it (#1667).
  ready?: Promise<unknown>;
  // Hears each socket read start; the returned function hears it answered. Under --ticks, so the loop can say when it is quiet (#3681).
  serving?: (pathname: string) => () => void;
  prompt?: (kind: 'issue' | 'pr', number: number) => Promise<object>;
  // The rest read the checkout's one dirsql instance, which is the loop's (#1474).
  agentPrompt?: (name: string) => Promise<object>;
  settings?: { list: () => Promise<object>; set: (key: string, value: unknown) => Promise<object> };
  // `tf test`: runs the specs `args` name on GitHub Actions at `sha` and answers once the run ends (#1650).
  test?: (sha: string, args: string[]) => Promise<object>;
  agents?: () => Promise<object[]>;
  // The session's subagents at work, as the mod's agent list holds them, for the review site's pane rows (#2144).
  live?: () => Promise<object[]>;
  // Clears a scheduled agent's `due`, so the loop runs it on its next tick (#2108).
  runAgent?: (name: string) => Promise<object>;
  reviews?: {
    list: () => Promise<object[]>;
    image: (hash: string, name: string) => Promise<string | undefined>;
    // Marks go on one branch and pull request until it merges (#2592).
    mark: (hashes: string[]) => Promise<{ found: boolean; url?: string }>;
    // Files an issue led by Kevin's text and quoting the flag, then marks it reviewed; `url` is the issue's (#2591, #2609).
    fileIssue?: (hash: string, text: string) => Promise<{ found: boolean; url?: string }>;
    // Answers once the review files change past `seen`, so the review site pushes them to its page (#1482).
    changed: (seen: number) => Promise<number>;
    // The flagged commit's diff, read from git (#1504).
    diff: (hash: string) => Promise<object>;
    // A `target = "pr"` review's merged pull request, read from GitHub only when its card shows (#1507).
    pullRequest?: (hash: string) => Promise<object | undefined>;
  };
  // A folder or file at main's head, for the review site's files page (#1629, #1965).
  files?: (path: string) => Promise<object | undefined>;
  // The trains and the pull requests riding them, for the review site's system tab (#1926).
  system?: () => Promise<object>;
  // What `tf throughput` prints for its default week, for the review site's analytics tab (#2826, #2866).
  analytics?: () => Promise<object>;
  // Main's spells of failing since a day, for `tf throughput` (#3218).
  failing?: (since: string) => Promise<import('./failing.js').Spell[]>;
  // `tf throughput`'s flaky train failures since a day, from the synced runs in the loop's dirsql (#3335).
  flakes?: (since: string) => Promise<object>;
  // When each issue in the loop's copy opened, for `tf throughput`, since only the loop opens dirsql (#1474, #3210).
  openings?: () => Promise<object>;
  // The local issue copy's bugs, for `tf throughput`, which may not open dirsql itself (#3211).
  bugIssues?: () => Promise<object>;
  // Calls `listener` after each machine's run, so `/api/machines` reads the system view again; returns the unsubscribe (#2536, #2701).
  systemChanges?: (listener: () => void) => () => void;
  // The review site's issue view starts an agent by claiming the issue, so tf's machines start it (#2105).
  start?: (number: number) => Promise<object>;
  // The review site's board ices an issue, or thaws it with `on` false, as a drag into or out of Icebox (#2879).
  icebox?: (number: number, on: boolean) => Promise<object>;
  // The review site's pane closes an issue and the pull requests it names, as the mod's x does (#2104).
  close?: (number: number, pullRequests: number[]) => Promise<object>;
  // The review site's pane cuts the release its button offers at `sha`, as the mod's does (#2252).
  release?: (sha: string) => Promise<object>;
  // The system tab's button asks the train machine for the next train now (#2732).
  startTrain?: (pulls: number[]) => Promise<object>;
  // The review site's status menu starts a plain run on main, as the mod's does (#2109).
  dispatch?: (kind: 'plain') => Promise<object>;
  // Each line the loop prints as a notice from now on, for the review site's toasts; returns the unsubscribe (#2109).
  notices?: (listener: (line: string) => void) => () => void;
  // `tf pause` stops the machines and drops what they hold; `tf resume` starts them on the repo and GitHub as they are (#3669).
  pause?: () => Promise<object>;
  resume?: () => Promise<object>;
  // Every machine's state and inputs: the whole set at once, then again after each change; returns the unsubscribe (#2533).
  machines?: (listener: (machines: object[]) => void) => () => void;
}
