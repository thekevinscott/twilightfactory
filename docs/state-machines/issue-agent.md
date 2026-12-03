# Issue agent

Works one issue through to a PR that fixes it. Kevin starts one from the pane or the issue drilldown with `a`, or auto mode starts them. Code: `packages/twilight-factory/src/issue-agent.ts` (`issueAgents`, `drilldownAgent`); wiring in `packages/twilight-factory/src/extension.ts` (`dispatch`, `show`). Each agent's lifecycle is the [agent owner](agent-owner.md).

## Inputs

| Input | Read from |
| --- | --- |
| dispatch | the `a` key on an issue row in the pane, or in the drilldown when no agent is attached; or auto mode |
| auto mode | `[agents]` in `.twilightfactory.toml`: `auto` (default false), `skip_labels` (default `["icebox"]`), `max_running` (default 3); the status menu toggles `auto` |
| ready issues | open issues (`gh.autoQueue`), less epics, pull requests, `red` issues and skipped labels; a sub-issue waits on the open sub-issue before it in its epic, and an issue whose body says `depends on #N` waits while #N is open |
| issue agents | worktrees at `.worktrees/issue-<N>` on branch `issue-<N>` (`git worktree list`) |
| at work | the [agent owner](agent-owner.md): a process in the worktree, or an agent tf is starting there |
| fix PR | newest open or merged PR that closes the issue (`gh.fixPullRequest`) |
| fix PRs | every open or merged PR that closes the issue, with whether each is a draft (`gh.issuePullRequests`) |
| PR run | newest completed `pr-tests.yml` run on the fix PR's branch (`gh.lastBranchRun`) |
| iceboxed | the issue's `icebox` label (`gh.iceboxed`) |
| agents started | tf's comments on the issue marked `<!-- tf:resumed -->`; one marked `<!-- tf:asked -->` hands it to Kevin |

Nothing is stored. An issue has an agent while its worktree exists, so a restart picks every issue agent up again on the first refresh. What tf keeps is for the screen only: each issue's last phase and the run to open in the inspector.

## Phases

`phase(issue)`, as last derived:

- undefined: no worktree for the issue.
- **fixing**: an agent is at work in the worktree.
- **question**: the issue has tf's asked comment, or tf just posted it, or a draft waiting on Kevin's approval closes or mentions it. The pane shows the issue as NEEDS_KEVIN.
- **waiting**: no agent at work, and nothing to act on: the fix PR is merged, green or still being tested.

The drilldown adds **completed**: **waiting** and its last fix PR lookup found the PR merged. The drilldown looks the PR up when it opens and whenever the agent starts or stops.

## Transitions

- Dispatch on an issue with no worktree and no fix PRs: create `issue-<N>` from `origin/main` and start an agent in it with the issue's URL. With a worktree: nothing; the refresh tends it. With an open or merged fix PR on any branch: nothing; the issue is fixed or being fixed, so tf won't start a second agent.
- Every refresh, for each issue worktree, one at a time per issue:
  1. More than one open fix PR that is not a draft: tf closes each but the newest, with a comment naming the one it keeps. Drafts wait on Kevin, so tf leaves them. `tf run` does this step alone, for the Claude Code mod, which runs the agents (#611).
  2. An agent at work: **fixing**. One whose worktree changed nothing for `TF_HUNG_MS` (20 minutes) is stopped, and the next refresh replaces it.
  3. Follow-up ([agent owner](agent-owner.md)): nothing to act on is **waiting**. So is an issue labeled `icebox`: it gets no new agent, from tf or from `tf follow-up` (#750).
  4. The issue has the asked comment, or an open draft whose body starts with `Needs Kevin's approval` closes or mentions it (`Fixes #N` or `Refs #N`): **question**. No comment and no new agent for the draft (#518).
  5. tf already started `MAX_RESUMES` (3) new agents there: comment that Kevin is needed: **question**.
  6. Otherwise comment the next count and start a fresh agent in the worktree with the task and the follow-up: no fix PR, "open one that says `Fixes #N`"; a failed `pr-tests.yml` run on the PR's head, its logs.
- Auto mode, every refresh after the tend, one pass at a time: each ready issue with no worktree is dispatched, oldest first, while fewer than `max_running` agents are at work (issue agents, the fixer and conflict resolvers). Each waiting issue gets one `auto: waits on #N` notice on its row per session.
- The worktree sweep ([worktree-sweep.md](worktree-sweep.md)) removes the worktree once its PR closes; the issue then has no agent.

## What tf shows

- The pane marks the issue as worked on while the agent runs, with the phase `fixing` ([pr-pane.md](pr-pane.md)).
- The drilldown shows `agent · <phase> · PR #<n>`; Enter opens the agent's last session in this tf.

## Known gaps

- Auto mode orders only by sub-issue order and `depends on #N`. Issues that touch the same files but say nothing about each other run at once.
- tf closes duplicate fix PRs only for issues with an agent worktree; two open PRs on an issue with none both stay open.
- Any worktree named `issue-<N>` counts as tf's, including one made by hand. An idle process in it, such as a shell, is stopped after `TF_HUNG_MS`.
- A closed issue whose worktree is left behind, with no fix PR, still gets new agents until the cap.
- After a restart the inspector has no run for an agent until tf starts the next one.
