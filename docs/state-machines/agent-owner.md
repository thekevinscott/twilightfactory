# Agent owner

The lifecycle tf gives an agent it owns until that agent's pull request is green: the red fixer ([red-fixer.md](red-fixer.md)) and each issue agent ([issue-agent.md](issue-agent.md)). Code: `agentOwner` and `pullRequestFollowUp` in `packages/twilight-factory/src/agent-owner.ts`; the worktree reads in `packages/twilight-factory/src/agent-worktree.ts`; starting in `packages/twilight-factory/src/subagents.ts` (Pi) or `packages/twilight-factory/src/claude-agents.ts` (`tf run`).

The owner stores nothing. Each agent has its own worktree, and every refresh derives where it stands from the worktree, the processes in it and the agent's issues. What it keeps is for the screen only: the worktrees with an agent starting, and each worktree's last run for the inspector.

## Inputs

| Input | Read from |
| --- | --- |
| alive | any process whose cwd is in the worktree (`/proc/*/cwd`) |
| starting | tf asked its host (pi-subagents, or a `claude` process under `tf run`) for an agent there and it has not finished |
| last activity | newest of the worktree's last commit, its index and its changed files; tf touches the index when it starts an agent |
| agents started | tf's comments on the agent's issues marked `<!-- tf:resumed -->`, the most on any one issue |
| asked | a comment on one of the issues with `<!-- tf:asked -->` on a line of its own, outside a code block; a marker quoted in prose does not count |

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

## Decisions

- `atWork(dir)`: no process alive is at work only while starting. A live one whose last activity is older than `TF_HUNG_MS` (20 minutes) gets SIGTERM; it still counts as at work until the next refresh sees it gone.
- `takeOver(issues, start)`, for a stopped agent with a follow-up:
  - asked: **question**.
  - `MAX_RESUMES` (3) agents started: comment on each issue that Kevin is needed, with the asked marker: **question**.
  - Otherwise: comment the next count with the resumed marker, then `start`, which launches a fresh agent in the worktree: **fixing**. It does not see the last one's conversation; the follow-up tells it where things stand.
- `once(key, work)`: one tend at a time per key, since every refresh calls it again.

## Runners

pi-subagents starts runners attached, in tf's session, with `PR_SET_PDEATHSIG` set to SIGTERM through `setpriv` (`patches/pi-subagents`). When tf ends, however it ends (quit, SIGINT, SIGKILL), the kernel sends each runner SIGTERM, so every agent dies with its tf (#377, #461). tf keeps no record of its runners and never looks for them.

Under `tf run` each agent is a headless Claude Code session: `claude --print` in its worktree, with the agent's system prompt appended, the `tf_*` tools from `tf mcp`, and a PreToolUse hook (`tf hook`) that refuses the gh CLI and direct GitHub API calls (`claude-agents.ts`, #544). tf starts it the same way: attached, through `setpriv --pdeathsig TERM`, so it dies with tf too. Its conversation is Claude Code's own, kept under the worktree's folder; `claude --continue` in the worktree opens it, to read it or to message the agent once it has stopped. tf stores nothing about it.
