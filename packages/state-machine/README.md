# twilight-state-machine

Decides what twilightfactory does next. The caller supplies how to fetch each input; the machine returns one state. The caller acts on it and exits; the next tick calls the machine again.

```typescript
import { twilightStateMachine } from 'twilight-state-machine';

const state = await twilightStateMachine(inputs); // STOP | GO_PLAIN | GO_MEASURED | FILE_ISSUE | FILE_FLAKE
```

`inputs` is `{ lastRun, openRedIssue, passedElsewhere, lastMeasuredRun, head }`, each an async function, called only when the state depends on it. `lastRun` returns the latest run of either kind, one entry of `gh run list --json status,conclusion,createdAt,headSha`, or `null`. `head` returns the head commit of the default branch, and is called when the last run is red, or passed an hour ago or more and the last measured run passed. `lastMeasuredRun` returns the latest speed and memory run. `openRedIssue` returns whether an issue for the red main branch is open, and is called only when the last run is red and main has not moved past it; FILE_ISSUE tells the caller to open one. `passedElsewhere` is optional; it returns whether the last run's code passed in another full run of the same kind, such as its branch's run, and is called only when FILE_ISSUE would follow; then FILE_FLAKE tells the caller to file the failure as a flake. A measured run replaces the plain run. Everything is derived from GitHub; the machine needs no stored state.

| Last run | State |
|---|---|
| none | `GO_MEASURED` |
| in progress or queued | `STOP` |
| red (failed or timed out), new commits since (the fix merged), last measured run red | `GO_MEASURED` |
| red, new commits since, last measured run not red | `GO_PLAIN` |
| red, no new commits, no red issue open, same code passed elsewhere | `FILE_FLAKE` |
| red, no new commits, no red issue open | `FILE_ISSUE` |
| red, no new commits, red issue open | `STOP` |
| passed less than an hour ago | `STOP` |
| passed an hour ago or more, last measured run did not pass | `GO_MEASURED` |
| passed an hour ago or more, no new commits | `STOP` |
| passed an hour ago or more, new commits, measured run under a day old | `GO_PLAIN` |
| passed an hour ago or more, new commits, no measured run in a day or more | `GO_MEASURED` |
