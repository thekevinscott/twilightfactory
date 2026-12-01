# Issue agent

Works one issue through to a PR that fixes it. Kevin starts one from the pane or the issue drilldown with `a`. Code: `packages/twilight-factory/src/issue-agent.ts` (`issueAgents`, `drilldownAgent`); wiring in `packages/twilight-factory/src/extension.ts` (`dispatch`, `show`). Each agent's lifecycle is the [agent owner](agent-owner.md).

## Inputs

| Input | Read from |
| --- | --- |
| dispatch | the `a` key on an issue row in the pane, or in the drilldown when no agent is attached |
| fix PR | newest open or merged PR that closes the issue (`gh.fixPullRequest`) |
| PR run | newest completed `pr-tests.yml` run on the fix PR's branch (`gh.lastBranchRun`) |

In memory for the session: a map from issue number to its owner. A restart forgets every issue agent; unlike the fixer, tf does not take any of them over.

## Phases

`phase(issue)`:

- undefined: no agent on the issue.
- **fixing**: the agent is running.
- **question**: the owner is **asked**.
- **waiting**: the agent stopped.

The drilldown adds **completed**: **waiting** and its last fix PR lookup found the PR merged. The drilldown looks the PR up when it opens and whenever the agent starts or stops.

## Transitions

- Dispatch on an issue with no agent: add an owner and `start` it with the issue's URL. A failed start removes it, so it can be dispatched again. Dispatch on an issue that has one: nothing.
- Every refresh, for each agent: `tend`, which `resume`s with the follow-up. No fix PR: "open one that says `Fixes #N`". A failed `pr-tests.yml` run on the PR's head: its logs. Merged, green or still running: nothing. Out of resumes: comment on the issue that Kevin is needed.

## What tf shows

- The pane marks the issue as worked on while the agent runs, with the phase `fixing` ([pr-pane.md](pr-pane.md)).
- The drilldown shows `agent · <phase> · PR #<n>`; Enter opens the agent's session.
