# Issue (draft)

```mermaid
stateDiagram-v2
  [*] --> UNCLAIMED: issue opened
  UNCLAIMED --> WORKING: agent dispatched
  WORKING --> PR: agent opens PR, exits
  WORKING --> UNCLAIMED: agent exits, no PR
  WORKING --> NEEDS_KEVIN: agent asks / out of tries
  PR --> CONFLICTED: PR conflicts with main
  CONFLICTED --> WORKING: resolver dispatched
  PR --> WORKING: PR's tests fail
  PR --> NEEDS_KEVIN: PR is a draft needing approval
  NEEDS_KEVIN --> PR: Kevin approves
  NEEDS_KEVIN --> WORKING: Kevin answers
  PR --> MERGED: PR merges
  UNCLAIMED --> CLOSED: closed not planned
  MERGED --> [*]
  CLOSED --> [*]

  state WORKING {
    [*] --> agent
    note right of agent: runs the agent machine for its kind
  }
```
