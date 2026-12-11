// Why something the mod ran failed (#835). The mod draws a fixed label per kind, never the process's own text.
export type Failure = 'crashed' | 'timed-out' | 'refused' | 'denied' | 'no-agent-type' | 'unregistered' | 'hook-refused';

// What `tf state --json` prints, as far as the mod draws it.
export interface Issue {
  number: number;
  title: string;
  url?: string;
  state: 'open' | 'closed';
  // The issue machine's icon, from a loop older than the mod; the row draws `status` (#1281).
  icon?: string;
  // The issue machine's state, e.g. PR while an open pull request closes it.
  status?: string;
  // Set by the mod while one of this session's agents works on the issue.
  atWork?: true;
  progress?: { done: number; total: number };
  // tf's newest comment on the issue or on an open pull request that closes it.
  note?: string;
  // The open pull requests that close it.
  pullRequests?: number[];
  // tf asked Kevin on it: an agent ran out of tries.
  asking?: true;
  // An open issue blocks it, so tf leaves it waiting (#2165).
  blocked?: true;
  subIssues?: Issue[];
  // The open issues that block it; the pane nests it under one (#2170).
  blockedBy?: number[];
}

export interface Main {
  state: string;
  running?: string;
  // A run in progress: when it started, and the last green run's duration in seconds.
  started?: string;
  typical?: number;
  fixing?: number[];
  // The last run failed and no fix's run passed since (#1809).
  failing?: true;
  lastRun?: number;
  // The running tests run's progress so far.
  progress?: RunProgress;
  // The state as the status row reads it, and its colour, from tf's API (#1275).
  label?: string;
  tone?: 'green' | 'blue' | 'orange' | 'red';
}

// A warning the status row shows, with the detail behind its text.
export type Warning =
  | { kind: 'read-only'; session: string; text: string }
  | { kind: 'stale'; ms: number; text: string }
  | { kind: 'behind'; commits: number; text: string }
  | { kind: 'config'; text: string };

export interface RunProgress {
  done: number;
  total: number;
  failed: string[];
}

export interface Release {
  due: boolean;
  sha?: string;
  tag?: string;
  since?: string;
}

export interface Snapshot {
  repo?: string;
  // When tf's loop built this snapshot; a read may answer with an earlier one (#1238).
  builtAt?: string;
  main?: Main;
  release?: Release;
  issues: Issue[];
  // Set when the issues could not be read, so none of them left the open list.
  issuesError?: string;
  // tf's own pause line, in place of main's state.
  error?: string;
  // Set by the mod when `tf state --json` gave no snapshot.
  failure?: Failure;
  // That failure's error line or exception message, drawn only in the pane's error rows (#839).
  failureDetail?: string;
  // The output line the latest pull notice carried, kept across reads until main pulls again (#849).
  noticeDetail?: string;
  // When tf's loop said it was exiting on new code; set until a read answers again (#1278).
  restarting?: number;
  warning?: string;
  warnings?: Warning[];
  // Commits main lacks from origin/main, set once tf should have pulled them.
  behind?: number;
}

// The open pull request on the issue's branch.
export interface IssuePullRequest {
  number: number;
  title: string;
  url: string;
  body: string;
  comments: { author: string; createdAt: string; body: string }[];
  diff: string[];
  additions: number;
  deletions: number;
}

// What `tf issue <number> --json` prints.
export interface IssueDetail {
  number: number;
  title: string;
  url: string;
  author: string;
  labels: string[];
  state?: 'open' | 'closed';
  // GitHub's: `completed`, `not_planned`, ...
  stateReason?: string;
  body: string;
  comments: { author: string; createdAt: string; body: string }[];
  pullRequest?: IssuePullRequest;
  // The URL of the newest open or merged pull request that closes the issue.
  closingPullRequest?: string;
}

// The review view: open until back, showing the review site's URL once its server answers (#1400).
export interface Review {
  open: boolean;
  url: string;
}

export type Tab = 'issue' | 'pr' | 'diff' | 'agent';

// The issue Enter opened, number 0 for none: loading while neither `issue` nor `failure` is set.
export interface Opened {
  number: number;
  issue?: IssueDetail;
  failure?: Failure;
  // The issue view's tab; the issue itself when unset.
  tab?: Tab;
}

// Issues that left the open list, each since `start`, and the time the fade last drew at.
export interface Fading {
  now: number;
  issues: { issue: Issue; start: number }[];
}

// Whether the status row's menu is open.
export interface RunMenu {
  open: boolean;
}

// The settings view, open over the list: this checkout's .twilightfactory/state.json, or why it couldn't be read.
export interface SettingsView {
  open: boolean;
  values?: Record<string, unknown>;
  failure?: Failure;
  // Set once the ring is on the popover, so its values show only where typing reaches them.
  ringed?: true;
}

// One agent in agents/<name>/, as `tf agents --json` lists it: its cron's next fire, and the latest one a run now answers.
export interface ScheduledAgent {
  name: string;
  cron: string;
  next?: string;
  last?: string;
  // False for an agent whose cron starts nothing until Kevin turns it on (#2347).
  active?: boolean;
}

// The robot button's list of scheduled agents, open over the list, or why it couldn't be read (#1239).
export interface ScheduledView {
  open: boolean;
  agents?: ScheduledAgent[];
  failure?: Failure;
}

// The issue list's search field: hidden until / opens it, and the text that narrows the list (#1648).
export interface SearchView {
  open: boolean;
  text: string;
}

// A subagent of this session that has not ended, as the status row shows it.
export interface Running {
  id: string;
  description: string;
  cwd: string;
}

declare module 'claude-code' {
  interface PluginState {
    tf: {
      snapshot: Shaped<Snapshot>;
      opened: Shaped<Opened>;
      review: Shaped<Review>;
      fading: Shaped<Fading>;
      menu: Shaped<RunMenu>;
      agents: Shaped<Running[]>;
      expanded: Shaped<number[]>;
      closedShown: Shaped<number[]>;
      settings: Shaped<SettingsView>;
      scheduled: Shaped<ScheduledView>;
      search: Shaped<SearchView>;
    };
  }
}
