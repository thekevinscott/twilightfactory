// What `tf state --json` prints, as far as the mod draws it.
export interface Issue {
  number: number
  title: string
  state: 'open' | 'closed'
  // The issue machine's icon (docs/state-machines/issue.md).
  icon?: string
  progress?: { done: number; total: number }
  // tf's newest comment on the issue or on an open pull request that closes it.
  note?: string
  subIssues?: Issue[]
}

export interface Main {
  state: string
  running?: string
  fixing?: number[]
  // "question" once tf asked Kevin on a red issue.
  phase?: 'question'
  lastRun?: number
}

// What `tf fixer --json` prints: the red fixer's phase, and a prompt when a new fixer should start in `dir`.
export interface FixerStep {
  phase?: string
  dir?: string
  prompt?: string
}

export interface Review {
  text: string
  // The bar alone, for a row too narrow for text.
  bare?: string
  full: boolean
  // The newest commit a review record covers; none before the first review.
  from?: string
}

export interface Release {
  due: boolean
  sha?: string
  tag?: string
  since?: string
}

// Present while `[agents] auto` is on: the ready issues, oldest first, that have no agent worktree yet.
export interface Auto {
  ready: number[]
  maxRunning: number
}

export interface Snapshot {
  repo?: string
  main?: Main
  review?: Review
  release?: Release
  // Auto mode, from .twilightfactory.toml.
  autoMode?: boolean
  issues: Issue[]
  auto?: Auto
  // Set when the issues could not be read, so none of them left the open list.
  issuesError?: string
  error?: string
  // tf's loop lets another Claude Code session in the repository write.
  readOnly?: boolean
  // The red fixer's phase, shown on the red issues' rows.
  phase?: string
  warning?: string
  // Commits main lacks from origin/main, set once tf should have pulled them.
  behind?: number
}

// A draft waiting on Kevin's approval for the issue (#519).
export interface Approval {
  number: number
  title: string
  body: string
  files: { name: string; additions: number; deletions: number }[]
}

// What `tf issue <number> --json` prints.
export interface IssueDetail {
  number: number
  title: string
  author: string
  labels: string[]
  body: string
  comments: { author: string; createdAt: string; body: string }[]
  // Smallest first: the first is the one to approve.
  approvals?: Approval[]
}

// What `tf follow-up <number> --json` prints: `prompt` is a new agent's task, which tf has counted on the issue.
export interface FollowUp {
  phase: 'fixing' | 'question' | 'waiting'
  prompt?: string
}

// What `tf conflicts --json` prints: the resolver to start for each pull request whose head it marked.
export interface Conflict {
  number: number
  task: string
}
export type Answer = 'approve' | 'reject'

// The issue Enter opened, number 0 for none: loading while neither `issue` nor `error` is set.
// `confirming` is Kevin's answer to the first draft awaiting its second press; `answered` says how it went.
export interface Opened {
  number: number
  issue?: IssueDetail
  error?: string
  confirming?: Answer
  answered?: string
}

// One entry of what `tf spec-reviews --json` prints: a merged pull request and its reviewer's task.
export interface SpecReview {
  number: number
  prompt: string
}

// Issues that left the open list, each since `start`, and the time the fade last drew at.
export interface Fading {
  now: number
  issues: { issue: Issue; start: number }[]
}

// Whether the status row's menu is open.
export interface RunMenu {
  open: boolean
}

// A subagent of this session that has not ended, as the status row shows it.
export interface Running {
  id: string
  description: string
}

declare module 'claude-code' {
  interface PluginState {
    tf: { snapshot: Shaped<Snapshot>; opened: Shaped<Opened>; diff: Shaped<string[]>; fading: Shaped<Fading>; menu: Shaped<RunMenu>; agents: Shaped<Running[]>; expanded: Shaped<number[]> }
  }
}
