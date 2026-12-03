# Agent: conflict resolver (draft)

```mermaid
stateDiagram-v2
  [*] --> STARTING: PR conflicts at a head not tried yet
  STARTING --> RESOLVING: process up
  RESOLVING --> DONE: merged main in and pushed
  RESOLVING --> GAVE_UP: can't resolve, comments the files
  GAVE_UP --> STARTING: new head pushed, still conflicts
  DONE --> [*]
```
