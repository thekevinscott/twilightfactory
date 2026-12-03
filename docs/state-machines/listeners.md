# Listeners

What makes each machine rerun (#448). Every entity reruns on its own when one of its inputs changes; nothing reruns everything on a global tick. Code: `entity` and `listen` in `packages/twilight-factory/src/entity.ts`, wired in `core.ts` (`tfCore`), which Pi (`extension.ts`) and `tf run` (`run.ts`) both host; `subscriptions` and the endpoints in `packages/gh/src/subscriptions.ts`.

An event only says "rerun". The machine still reads every input fresh from GitHub, git and the OS, so tf stores no state: a missed event is caught by the next poll, a doubled one costs a rerun, and a restart reruns every machine once. Reruns of one machine never overlap; events during a run fold into one more run after it.

## Entities and their inputs

| Entity | Machine | Listens to |
| --- | --- | --- |
| main | [main.md](main.md), with the [red fixer](red-fixer.md), the red issues' 🟠 and the [release check](release.md) | `tests.yml` runs on `main`, `GET /commits/HEAD`, open `red` issues; timer `refresh_ms` (the clock for `interval_ms`, the fixer's process) |
| pane | the issue rows of [pr-pane.md](pr-pane.md) and [epic-close.md](epic-close.md) | the open issue list (it holds open PRs too); an issue filed from the chat |
| auto-merge | auto-merge on open PRs | the open PR list |
| issue agents | [issue-agent.md](issue-agent.md) | timer `refresh_ms` (agents are processes in worktrees) |
| review | the review bar ([review.md](review.md)) | timer `refresh_ms` (it reads git) |

The pull request passes listen the same way: the closed-PR pass to the recent PR list and main's head, the conflict pass to the open PR list, main's head and GH's `pull_request.conflicted` event, which `packages/gh` polls every `poll_ms` ([pull-request-events.md](pull-request-events.md), [conflicts.md](conflicts.md)).

Starting a run from the run menu or confirming a release reruns main.

## Polling through `packages/gh`

Machines never call GitHub on their own schedule. They subscribe to endpoints through `gh.subscriptions`, which owns the polling:

- One poll per endpoint, however many entities subscribe; each change fans out to every subscriber.
- An endpoint polls as often as its most eager subscriber asks (`watch_ms`, default 5 seconds; `TF_WATCH_MS` overrides it), and slows once that one leaves.
- The first poll waits one interval, after each machine's first run. A listener hears the first read and every read that differs from the one before: the ETag, or a hash of the body when GitHub sends none. A failed read forgets the last answer, so the next good one is heard; the machine's own read reports the error.
- Polls go through the token's pool in `client`: an unchanged answer is a 304, which costs no rate limit, and the pool's pause on a rate limit stops polls too. Identical GETs in flight on one pool share one request.
- `ping(route)` is the webhook path: it reads every subscribed endpoint on that route at once and restarts its poll. `deliver(event)` pings the routes a repo webhook moves (`webhookRoutes`).

## Webhooks

With `webhooks = true` in the config (`TF_WEBHOOKS=1`), GitHub calls tf back (#744). Code: `packages/twilight-factory/src/webhooks.ts`, `packages/gh/src/webhook-server.ts`.

- At start the loop listens on a random localhost port with a random secret, and runs `gh webhook forward` (the `cli/gh-webhook` extension) for `push`, `pull_request`, `issues`, `issue_comment`, `workflow_run` and `check_suite`. The forwarder makes a temporary repo hook and relays its deliveries over a websocket, so there is no public endpoint. It needs a `gh` login with admin on the repo, and GitHub allows one forwarder per repo, so only one tf loop per repo can take webhooks.
- A delivery whose signature checks out calls `deliver`: it only pings, so the machines still read every input fresh and a webhook is never state.
- Every endpoint is then polled every `poll_ms` instead of `watch_ms`. Each machine runs once at start, and the slow poll catches deliveries missed while tf or the forwarder was down.
- A forwarder that exits is reported and started again after `poll_ms`.
