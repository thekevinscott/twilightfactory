# Agent owner

The lifecycle tf gives an agent it owns until that agent's pull request is green: each issue agent ([issue-agent.md](issue-agent.md)). The red fixer uses only `pullRequestFollowUp` and `MAX_RESUMES` from it; its lifecycle is derived on each refresh ([red-fixer.md](red-fixer.md)). Code: `agentOwner` and `pullRequestFollowUp` in `packages/twilight-factory/src/agent-owner.ts`; starting and resuming in `packages/twilight-factory/src/subagents.ts`.

The owner lives in tf's memory for the session. A restart forgets it; each machine that uses it says how it recovers.

## State

| Field | Meaning |
| --- | --- |
| `agent` | undefined until `start`; then the record below |
| `agent.live` | a session (start or resume) is running |
| `agent.id` | the latest pi-subagents run id; kept after the agent stops so it can be opened |
| `agent.resumes` | resumes since the first session |
| `agent.asked` | tf handed the issue to Kevin |
| `busy` | a `tend` is in progress |

## States

- **none**: never started (`started()` false).
- **working**: `live`. Shown as the phase `fixing`.
- **stopped**: not `live`, not `asked`. Shown as `waiting`.
- **asked**: `asked`. Shown as `question`. Final for the session: `tend` does nothing more.

## Inputs

`pullRequestFollowUp` decides what a stopped agent missed. It reads:

| Input | Read from |
| --- | --- |
| fix PR | the newest open or merged PR that closes one of the agent's issues (`gh.fixPullRequest`: GraphQL `closedByPullRequestsReferences`); by `Fixes #N`, not by branch name |
| PR run | the newest completed run of the given workflow on that PR's branch (`gh.lastBranchRun`) |

It returns:

1. No fix PR: the machine's "no pull request" message.
2. Fix PR merged: nothing.
3. No PR run, a run for an older head, or a run that is not red: nothing.
4. Otherwise: "the run failed, read its logs, fix it, push to the branch".

## Transitions

- `start(task)`: **none**/any to **working**. Resets `resumes` and `asked`.
- The pi-subagents run completes (`subagent:async-complete` for its id), or the spawn fails: **working** to **stopped**.
- `tend(work)`: runs `work` only when not `busy`, not **working** and not **asked**. Each machine's `work` calls `resume`.
- `resume(followUp, ask)` from **stopped**, with an `id`:
  - `followUp` returns nothing: stays **stopped**.
  - `resumes` already at `MAX_RESUMES` (3): **asked**; `ask` comments on the issue that Kevin is needed.
  - Otherwise: `resumes` + 1, resumes the same session with the message: **working**.

## Runner records

pi-subagents starts runners detached, so they outlive a killed tf. `subagents.ts` writes one JSON file per runner under `$TMPDIR/twilightfactory-runners-<uid>/` (agent, cwd, pid, start time, owning tf's pid and start time) and deletes it when the run completes.

- On a clean exit or SIGINT, tf stops every runner it started and deletes their records.
- Before spawning an agent, tf stops each recorded runner of that agent in the same cwd whose owning tf is gone, and deletes its record. A pid reused by another process is left alone.
