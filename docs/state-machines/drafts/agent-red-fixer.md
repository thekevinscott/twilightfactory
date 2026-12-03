# Agent: red fixer (draft)

```mermaid
stateDiagram-v2
  [*] --> STARTING: main's run fails
  STARTING --> FILING: process up
  FILING --> FIXING: red issue filed
  FIXING --> STOPPED: process exits / hung
  STOPPED --> STARTING: follow-up, under the resume cap
  STOPPED --> QUESTION: resume cap hit
  STOPPED --> DONE: fix PR merged and main moved past the run
  DONE --> [*]
```
