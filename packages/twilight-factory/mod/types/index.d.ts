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

declare module 'claude-code' {
  interface PluginState {
    tf: { snapshot: Shaped<Snapshot> }
  }
}
