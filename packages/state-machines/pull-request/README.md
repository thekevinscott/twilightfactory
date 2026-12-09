# Pull request

Inputs:

- the pull request, and whether it has merged or closed (GitHub)
- whether a fix train named it the culprit, with that run's failing tests (GitHub)
- its local worktree, `.worktrees/<head branch>` (git)
- `.state/pr/agent.json` in the worktree, separate from the issue's `.state/agent/agent.json`
- its labels, and its newest `tests.yml` run on its head (GitHub)
- whether an agent is working on the PR: from its start until it has delivered or commented
- whether its issue's agent is working: `.state/agent/agent.json` in the same worktree says `working`
- whether it is a feeder: `merge = "train"` in `.twilightfactory.toml`, and the pull request is neither a train nor labeled `run-ci`
- its merge state, auto-merge request and required checks (GitHub)

```mermaid
flowchart TD
    T[Tick] --> CL{Merged or closed?}
    CL -- yes --> CAW{Agent working?}
    CAW -- yes --> SA[STOP_AGENT]
    CAW -- no --> WT
    CL -- no --> IA{Its issue's agent working<br/>and its own not?}
    IA -- yes --> IAM{Set to auto-merge?}
    IAM -- yes --> DAM
    IAM -- no --> WT
    IA -- no --> AW{Agent working?}
    AW -- yes --> AWM{Set to auto-merge?}
    AWM -- yes --> DAM[DISABLE_AUTOMERGE]
    AWM -- no --> AG[[agent.md: pull request]]
    AW -- no --> MC{Has merge conflicts?}
    MC -- yes --> AWM
    MC -- no --> NC{New comments since<br/>tf last acted on it?}
    NC -- yes --> AWM
    NC -- no --> RF{Labeled run-ci and its newest<br/>own tests run failed, or the gate<br/>refused its harness change,<br/>since tf last acted on it?}
    RF -- yes --> AWM
    RF -- no --> CU{A fix train named it the<br/>culprit since tf last acted on it?}
    CU -- yes --> AWM
    CU -- no --> FD{A feeder under<br/>merge = train?}
    FD -- yes --> WT
    FD -- no --> AM{Set to auto-merge?}
    AM -- no --> SAM[SET_TO_AUTOMERGE]
    AM -- yes --> ST{Blocked for minutes with its<br/>required checks passing?}
    ST -- yes --> STK[STUCK]
    ST -- no --> WT[WAIT]
```

No pull request waits on Kevin. A draft counts as set to auto-merge off, so SET_TO_AUTOMERGE marks it ready and turns auto-merge on (#1233).

A merged or closed pull request has no more work, so tf stops an agent still working on it within one tick (#1836). It leaves the open list, so on each tick tf takes its number and branch from the recent pull request list the worktree sweep reads, and finds the agent by that branch's `.state/pr/agent.json`, with no per-branch read. A close made while tf was down counts too (#1859). Commits the agent made that the pull request lacks are kept under `refs/tf/undelivered/<branch>`. After a merge they also go to a new pull request into `main`, whether tf stopped the agent (#1886) or it still finished with them (#1883). An agent that finished on its own after the merge, with commits that neither the pull request nor `main` has, counts as working, so STOP_AGENT delivers them too (#1894).

"tf last acted" is the latest push or comment tf made on the PR.

An issue and its pull request share one worktree, so one agent works there at a time (#1489). While the issue's agent works, the pull request starts no agent of its own and keeps auto-merge off; conflicts and comments wait until the issue's agent is done. If its own agent is already working, it keeps going and the [issue machine](../issue/README.md) waits instead.

Auto-merge is on only while no agent is working, so the PR can't merge under an agent and lose its commits (#913). A PR that needs an agent has it turned off first, and the agent starts on a later tick (#1198). Once the agent has delivered or commented and nothing else calls for one, SET_TO_AUTOMERGE turns it back on.

A `run-ci` PR is judged by its own `tests.yml` run on its head, so a failed one blocks it until a new head passes in full. Failing only what main fails is not enough: no partial fixes (#1701). An agent fixes it forward; its push starts a new run (#893). A failed run counts only if it finished after tf last acted, so an agent that can't fix it and finishes with nothing isn't started again on the same run. A `run-ci` PR's agent is the fixer, so it never finishes with nothing: the [agent machine](../agent/README.md) starts it again until it commits, and it never rests on a comment while main fails (#1663). It also counts only once "Main is green" has failed the PR after that run finished, so an agent doesn't start before the gate has judged the run (#1200).

"Main is green" refuses a `run-ci` PR that changes the test harness before it dispatches the PR's run, so that head never gets one (#1718). That refusal counts like a failed run: when the head has no `tests.yml` run and the gate's newest verdict on it failed after tf last acted, with the harness reason in its annotation, an agent starts. Its prompt carries the gate's reason and asks it to move the harness change out of the PR (#1794).

Under trains, a train whose run fails doesn't land. tf splits its pull requests into two fix trains, each tested with its own pull request into main, and each fix train that fails splits again. A fix train whose run fails with one pull request in it names that pull request the culprit (#1798). tf starts the pull request's agent the way it does for a conflict, and the agent's task carries the failing tests and their messages from the train's run, so the agent can check its fix with `tf test`. A verdict counts only if it came after tf last acted, so once the agent pushes, the pull request is no longer a suspect and rides the regular train (#1805).

With `merge = "train"`, a train lands each feeder pull request, not GitHub's per-PR auto-merge. tf never sets a feeder to auto-merge, and never calls one stuck for lacking the train check. Conflicts and comments still start its agent, with auto-merge turned off first if it was on (#1802). A `run-ci` fix pull request is not a feeder: it gets auto-merge and lands once its own run passes in full, as without trains (#1863).

A pull request is stuck when it isn't a draft, has auto-merge on and its required checks passing, and GitHub still reports it `BLOCKED` 10 minutes after the latest of auto-merge going on, its head commit and its last required check. When GitHub flags no check on the head as required, every check counts as required, and a head with no checks is never stuck: those wait on the "Main is green" gate (#1707). Some repo rule blocks it: a ruleset, signed commits, a review. tf doesn't need to know which. STUCK does nothing on GitHub; the pane labels the pull request `stuck` (#1274).

Actions:

- **SET_TO_AUTOMERGE**: marks a draft ready, then turns on the PR's auto-merge. GitHub refuses auto-merge on a PR that can already merge (`CLEAN`, or `UNSTABLE` with optional checks failing), so that one is merged with a merge commit instead (#1375).
- **DISABLE_AUTOMERGE**: turns off the PR's auto-merge.
- **PUSH** (the agent's DELIVER): pushes the agent's commits to the PR's branch.
- The agent's COMMENT goes on the PR.
- **STOP_AGENT**: asks the Claude Code mod to stop the pull request's subagent (`pr #N`), keeps its undelivered commits under `refs/tf/undelivered/<branch>` and sets `state` to `stopped`. When the pull request merged, it then pushes those commits to `after-pr-<N>` and opens a `Follow up #<N>` pull request into `main` with them (#1886).
- **STUCK**: nothing yet; the pane shows it.

## Package

`twilight-pull-request-machine`, on the [generic machine](../state-machine/README.md). It only decides; tf acts on the state.

- `pullRequestState({ agentWorking, autoMerge, conflicted, newComments, ownTestsFailed, culprit, stuck, issueAgentWorking, feeder, closed })` returns `DISABLE_AUTOMERGE`, `SET_TO_AUTOMERGE`, `AGENT`, `STOP_AGENT`, `STUCK` or `WAIT`. `newComments` means since tf last acted on the PR. `ownTestsFailed` means it is labeled `run-ci` and its newest `tests.yml` run on its head failed or timed out after tf last acted on the PR, and "Main is green" failed on its head after that run finished; or the head has no run and "Main is green" refused it for a harness change after tf last acted. `culprit` means a fix train with it as its one failing pull request named it the culprit after tf last acted on it. `stuck` follows the rule above. `issueAgentWorking` means the issue's agent is working in the PR's worktree. `feeder`, optional, means `merge = "train"` is set and the PR is neither a train nor labeled `run-ci`. `closed`, optional, means it has merged or closed. `AGENT` enters the [agent machine](../agent/README.md) with the PR's parameters.
- `pullRequestMachine(inputs)` runs it over an async iterable per input.
