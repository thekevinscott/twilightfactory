# Epic (draft)

Kevin's version: rerun on every PR opened or closed.

```mermaid
stateDiagram-v2
  [*] --> WAIT
  WAIT --> WAIT: PR opened or closed, some PR still open
  WAIT --> CLOSED: PR opened or closed, no PR open
  CLOSED --> [*]: executor closes the epic
```

Edge: a new epic with sub-issues but no PRs yet has no open PRs, so it would close at once. Today's `epic-close` keys on sub-issues instead. Alternative:

```mermaid
stateDiagram-v2
  [*] --> OPEN
  OPEN --> OPEN: a sub-issue changes, some still open
  OPEN --> DONE: every sub-issue closed
  DONE --> [*]: executor closes the epic
```
