# Agent: issue agent (draft)

```mermaid
stateDiagram-v2
  [*] --> STARTING: dispatched
  STARTING --> FIXING: process up
  FIXING --> STOPPED: process exits
  FIXING --> STOPPED: hung (no change in worktree)
  STOPPED --> DONE: PR merged, or PR open and not failing
  STOPPED --> STARTING: follow-up (no PR / PR tests failed), under the resume cap
  STOPPED --> QUESTION: resume cap hit, or agent asked
  QUESTION --> STARTING: Kevin answers
  DONE --> [*]
```
