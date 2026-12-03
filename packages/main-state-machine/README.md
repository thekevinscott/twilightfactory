# main-state-machine

Decides what twilightfactory does next. The caller supplies how to fetch each input; the machine returns one state. The caller acts on it and exits; the next tick calls the machine again.

```typescript
import { mainStateMachine } from 'main-state-machine';

const state = await mainStateMachine(inputs); // STOP | GO | FILE_ISSUE
```

`inputs` is `{ lastRun, openRedIssue, head }`, each an async function, called only when the state depends on it. `lastRun` returns the latest run, one entry of `gh run list --json status,conclusion,createdAt,headSha`, or `null`. `head` returns the head commit of the default branch, and is called when the last run is red, or passed an hour ago or more. `openRedIssue` returns whether an issue for the red main branch is open, and is called only when the last run is red and main has not moved past it; FILE_ISSUE tells the caller to open one. Everything is derived from GitHub; the machine needs no stored state.

| Last run | State |
|---|---|
| none | `GO` |
| in progress or queued | `STOP` |
| red (failed or timed out), new commits since (the fix merged) | `GO` |
| red, no new commits, no red issue open | `FILE_ISSUE` |
| red, no new commits, red issue open | `STOP` |
| passed less than an hour ago | `STOP` |
| passed an hour ago or more, no new commits | `STOP` |
| passed an hour ago or more, new commits | `GO` |
