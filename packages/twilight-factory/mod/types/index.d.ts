// What `tf state --json` prints, as far as the mod draws it.
export interface Issue {
  number: number
  title: string
  state: 'open' | 'closed'
  // The issue machine's icon (docs/state-machines/issue.md).
  icon?: string
  progress?: { done: number; total: number }
}

export interface Main {
  state: string
  running?: string
  fixing?: number[]
}

export interface Snapshot {
  repo?: string
  main?: Main
  issues: Issue[]
  error?: string
}

// What `tf issue <number> --json` prints.
export interface IssueDetail {
  number: number
  title: string
  author: string
  labels: string[]
  body: string
  comments: { author: string; createdAt: string; body: string }[]
}

// The issue Enter opened, number 0 for none: loading while neither `issue` nor `error` is set.
export interface Opened {
  number: number
  issue?: IssueDetail
  error?: string
}

declare module 'claude-code' {
  interface PluginState {
    tf: { snapshot: Shaped<Snapshot>; opened: Shaped<Opened> }
  }
}
