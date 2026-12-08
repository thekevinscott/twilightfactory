# twilight-gh

The GitHub calls twilightfactory needs, one function each, on Octokit. Every function takes a client from `client(token)` and the repo as `owner/name`.

| Function | Call |
|---|---|
| `startRun(github, repo, kind)` | dispatch `tests.yml` on main with `kind=plain\|measured` |
| `fileIssue(github, repo, run)` | create an issue labelled `red` |
| `issueThread(github, repo, issue)`, `pullRequestThread(github, repo, number)` | read what an agent's task carries: the target, its comments, an issue's pull requests closed unmerged and a run-ci pull request's failed run. tf's loop builds them for `tf prompt` with a `held: "first"` client, which sends only what the loop doesn't hold yet |
| `pullRequestBody(github, repo, number)` | one pull request's body, and GitHub's HTML of it with attachment URLs signed. tf's loop reads it when the review site shows a `target = "pr"` card |
| `recentRuns(github, repo, count)` | the last `count` `tests.yml` runs on main |
| `runJobs(github, repo, runId)` | a run's jobs, latest attempt, with start and end times |
| `jobLog(github, repo, jobId)` | a job's log, as text |
| `dispatchTests(github, repo, ref, args)` | dispatch `pr-tests.yml` on a `tf-test/` ref with vitest `args`, for `tf test`; the run's id when GitHub returns it |
| `setUpTrainRules(github, repo, check)` | set main up for trains: update the ruleset that targets main in place to require a pull request and `check`, up to date with main, and to allow merge commits; create one only when none targets main, and never write classic protection. Allow merge commits and keep head branches after a merge, so `train` survives a landing. Keeps the ruleset's other rules and checks. Through `dispatchClient`, the app needs Administration: read and write |
| `takeCalls(token)` | no call: the calls this process's clients of `token` made since the last take that cost rate limit, by kind (`pr`, `issue`, `run`, `graphql`, `other`) |

What main's machine reads comes from `GH` events (`main.*`, below). To confirm a fix, take the kind of `main.red_run` with `runKind` and call `startRun`.

Every request a `client` sends carries `x-tf-path`: `write` for a REST write or a GraphQL mutation, `event` for one sent inside `asEvent` (the polls and webhook follow-ups of `GH`, `subscriptions`, `endpointCache` and the event streams), and `read` otherwise. Listeners those call run in `outsideEvent`, so their own requests are reads. tf's test proxy fails a spec on a GitHub request without it, or on a `read` not listed in `tests/request-paths.ts`, which holds the plain reads the audit found (#1387-#1394) and ends empty. The gh CLI can't set the header, so the proxy takes its requests (event-streams' `event` commands) as `event` (#1396).

The workflow must set `run-name: Tests (${{ inputs.kind }})` so measured runs can be told apart.

## Events

`GH` turns GitHub changes into events. Subscribe with `on`; there are no sources to define and nothing to start. `GH` knows how to watch each family of events, by poll and by webhook, and starts watching a family when its first listener subscribes.

```ts
const gh = new GH({ github, repo });
gh.on("pull_request", event => {});        // any pull request change: opened, edited, closed, conflicted, reviewed, checked
gh.on("pull_request.opened", event => {}); // only creations
// event.type, event.key, event.data, event.via ("poll" | "webhook")
```

Every event `on` supports:

| Type | Webhook | Poll | Default interval | Data |
|---|---|---|---|---|
| `pull_request.opened` | `pull_request.opened` | pull request list, by `updated` | `interval` (60s) | `{ number, nodeId, title, url, draft, author, head, base }` |
| `pull_request.edited` | `pull_request.edited` | pull request list, by `updated` | `interval` (60s) | the same |
| `pull_request.closed` | `pull_request.closed` | pull request list, by `updated` | `interval` (60s) | the same plus `merged` |
| `pull_request.conflicted` | `push` to the default branch; `pull_request` `closed` (merged), `opened`, `synchronize`, `reopened` | open pull requests, and each base branch's tip; a pull request is fetched only when its head or base tip moved since its last settled read | `interval` (60s) | the same plus `headSha` |
| `pull_request.reviewed` | `pull_request_review.submitted` | none | none | the same plus `review: { id, state, author }` |
| `pull_request.checked` | `check_suite.completed`, the pull request fetched | none | none | the same plus `checkSuite: { id, conclusion, headSha }` |
| `main.run` | `workflow_run`, `push`, `issues`, `pull_request` `opened`, `edited`, `closed` | `tests.yml` runs on main | `interval` (60s) | the newest run that tested (cancelled and skipped runs don't), or `null`; a job timeout reads as `timed_out` |
| `main.measured_run` | the same | the same | `interval` (60s) | the same among runs whose title has `(measured)` |
| `main.red_run` | the same | the same | `interval` (60s) | the newest failed or timed-out run, or `null` |
| `main.green_run` | the same | the same | `interval` (60s) | the newest passing run, or `null`; its `startedAt` and `updatedAt` give its duration |
| `main.completed_run` | the same | the same | `interval` (60s) | the newest complete run that tested, or `null`; `releaseCandidate` takes it |
| `main.head` | the same | `/commits/HEAD` | `interval` (60s) | the sha of `HEAD` |
| `main.red_issues` | the same | open issues labelled `red` | `interval` (60s) | their numbers |
| `main.commits_since_run` | the same | `/compare` from `main.run`'s head to `main.head`, once per pair | `interval` (60s) | how many commits main is past a complete run, else 0 |
| `main.fix_passed` | the same | as `fixPassed`, only while `main.run` failed and the head moved | `interval` (60s) | whether the head is the latest `run-ci` fix's code and its own run passed, else `false` |
| `main.dispatch_failed` | the same | `main.head`'s statuses | `interval` (60s) | whether tf's last `tf/tests` mark there is an error |
| `main.red_fixes` | the same | open pull requests and their closing issues, only while a `red` issue is open | `interval` (60s) | the numbers of those that close a `red` issue and lack `run-ci`, for `labelRunCi` |
| `issues.opened` | the same actions of `issues` | issue list, `since` the newest `updated_at` seen | `interval` (60s) | `{ number, title, body, state, labels, author, url }` |
| `issues.edited` | the same actions of `issues` | issue list, `since` the newest `updated_at` seen | `interval` (60s) | `{ number, title, body, state, labels, author, url }` |
| `issues.closed` | the same actions of `issues` | issue list, `since` the newest `updated_at` seen | `interval` (60s) | `{ number, title, body, state, labels, author, url }` |
| `issues.reopened` | the same actions of `issues` | issue list, `since` the newest `updated_at` seen | `interval` (60s) | `{ number, title, body, state, labels, author, url }` |
| `issues.labeled` | the same actions of `issues` | the same | `interval` (60s) | the same plus `label` |
| `issues.unlabeled` | the same actions of `issues` | the same | `interval` (60s) | the same plus `label` |
| `issue_comment.created` | `issue_comment.created` | the same list; comments by GraphQL for entries whose count rose | `interval` (60s) | `{ issue, id, body, author, url, createdAt, bot }` |
| `sub_issues.sub_issue_added` | the same actions of `sub_issues` | the same list; sub-issues by GraphQL, in the comments' query, for issues whose `updated_at` moved and the epics they were under | `interval` (60s) | `{ parent, sub, subIssues: { total, open } }`, the epic's counts after the change |
| `sub_issues.sub_issue_removed` | the same actions of `sub_issues` | the same list; sub-issues by GraphQL, in the comments' query, for issues whose `updated_at` moved and the epics they were under | `interval` (60s) | `{ parent, sub, subIssues: { total, open } }`, the epic's counts after the change |
| `sub_issues.sub_issue_closed` | none: the poll fires them when a sub-issue's state changes | the same | `interval` (60s) | the same |
| `sub_issues.sub_issue_reopened` | none: the poll fires them when a sub-issue's state changes | the same | `interval` (60s) | the same |
| `workflow_run.requested` | `workflow_run` on `tests.yml`, `main` | `tests.yml` runs on main | `interval` (60s) | `Run` |
| `workflow_run.in_progress` | `workflow_run` on `tests.yml`, `main` | `tests.yml` runs on main | `interval` (60s) | `Run` |
| `workflow_run.completed` | `workflow_run` on `tests.yml`, `main` | `tests.yml` runs on main | `interval` (60s) | `Run` |
| `pull_request_head.pushed` | `push` to the default branch; `pull_request` `opened`, `synchronize`, `reopened`, `edited` | open pull requests; each new head or base commit read once | `interval` (60s) | `{ number, headSha, committedAt, base, baseSha, baseCommittedAt }` |
| `pull_request_run.requested` | `workflow_run` on `tests.yml`, matched to open pull requests by head sha | `tests.yml` runs on any branch, the newest on each open pull request's head | `interval` (60s) | `{ number, run: Run }` |
| `pull_request_run.in_progress` | the same | the same | `interval` (60s) | the same |
| `pull_request_run.completed` | the same | the same | `interval` (60s) | the same |
| `pull_request_check.completed` | `check_run.completed`, matched to open pull requests by head sha | check runs on the head of each open pull request labeled `run-ci` | `interval` (60s) | `{ number, headSha, check: { id, name, conclusion, completedAt } }` |
| `test_run.completed` | `workflow_run` on `pr-tests.yml`, a `tf-test/` branch | `pr-tests.yml` runs on `tf-test/` branches that ended in the last hour; a run's failed jobs and logs read once | `interval` (60s) | `Run` plus `branch` and `failures`, each failing test with its message |

A listener on a family (`pull_request`) hears every type under it. `on` returns the unsubscribe; a family nobody listens to is not polled, and its webhooks are ignored.

Options: `github` (a client from `client(token)`, which sends ETags back so an unchanged poll is a free 304), `repo` as `owner/name`, `secret`, `interval`, `intervals`, `maxBackoff`, `remember`, `retries`, `delay`, `onError`, `streams`.

### Defining an event

Every event is defined with `defineWatcher` and registered in `src/definitions.ts`; add its row to the table above. A definition names the event types it fires, the webhook that carries them and how to read its changes, and how to poll for them:

```ts
export const issueWatcher = () => defineWatcher({
  types: ["issues.opened"],
  interval: 120_000, // optional; its own default between polls
  webhook: { event: "issues.opened", changes: ({ payload }) => [{ type: "issues.opened", key: `${payload.issue.number}`, data: payload.issue }] },
  poll: async ({ get, since }) => [], // changes since the last successful poll; `since` is null on the first
});
```

Types that share one read go in one definition, as opened, edited and closed do. A definition never sleeps or retries: `GH` owns all of the timing.

- Interval: `intervals["pull_request.opened"]` (a type or a family) wins, then the definition's `interval`, then `interval` (default 60s). Types that share a definition poll at the shortest interval set for any of them. A definition polls at once when it gains its first listener, and again at once when a type of it gains one, so a listener hears the current state without waiting an interval.
- Backoff: a failed poll doubles the wait, up to `maxBackoff` (default 15 minutes), and a success returns to the interval. A rate-limited poll waits for the limit's reset.
- Retries: `settle(read, settled)` reads again while `settled` is false, up to `retries` times (default 5), `delay` ms apart (default 2000), in a webhook. A poll reads once; the next poll reads again.
- Webhook and poll both run while something listens; the poll catches webhooks that never arrive.

- Queue: webhooks and polls feed one in-process queue ([p-queue](https://github.com/sindresorhus/p-queue), one handler at a time, in arrival order), so a webhook that never arrives is caught by the next poll.
- Dedupe: an event fires once per `type` + `key`, whether by webhook or poll. The last 10,000 keys are kept in memory (`remember`), so a restart can fire a change again.
- Webhooks: `receive(delivery)` takes one delivery, its signature checked by [@octokit/webhooks](https://github.com/octokit/webhooks.js) against `secret`. Without `secret`, events come from polls only and `receive` rejects. A webhook that needs more than its payload fetches it; the delivery is acknowledged first.
- Event streams: with `streams: true`, `GH` follows each open pull request with the gh CLI (`gh event listen --subscription <id> --follow`, the CLI named by `gh`) while a `pull_request` type has a listener, and refreshes the set every `interval`. GitHub offers no stream for a whole repository. It subscribes with `gh event subscription create` to state changes, head changes, merge conflicts, completed check suites and submitted reviews. Create returns the active subscription when there is one, so nothing is stored and a restart reuses them. A subscription is deleted and made again an hour before its 24 hours run out, and deleted when its pull request closes, to free its place under the account's cap; `stop()` keeps them. A state change, a head change or a conflict reads the pull request and goes through the `pull_request` webhook path as `closed`, `reopened` or `synchronize`; a review goes through `pull_request_review.submitted` and a check suite through `check_suite.completed`, all with `via: "webhook"` and no secret. A pull request gh can't subscribe (not in the preview, or at the cap) is left to the polls and tried again after 15 minutes. A listener that exits is started again on the next refresh. Stream failures are dropped; the polls carry on either way. The `pull_request.conflicted` poll reads a pull request only when its head or its base branch's tip moved since its last settled read, streamed or not (#1394).
- `idle()` resolves once the polls and webhooks under way are handled. `stop()` stops polling and drains the queue.

### Pull requests

- Keys: opened `<number>`, closed `<number>:<closed_at>`, edited `<number>:<hash of title, body, base>`, conflicted `<number>:<head sha>`, so one push fires a conflict at most once; reviewed `<number>:<review id>`, checked `<number>:<check suite id>:<updated_at>`.
- Poll: one read of the pull request list, by `updated`, for opened, edited and closed. Opened comes from `created_at` and closed from `closed_at`, both at or after the last poll (less a minute for clock skew). Edited is a change in title, body or base from the last poll.
- The first poll fires each open pull request on the list's first page as `pull_request.opened`, so a new listener gets the current list. Dedupe lives in memory, so a restart fires them again. Closes and edits made while nothing was watching are missed.

`pull_request.conflicted` is an open pull request that is not a draft and conflicts with its base (`mergeable_state` `dirty`).

- Webhooks: a push to the default branch or a merged pull request checks every open pull request; `opened`, `synchronize` and `reopened` check that one. Payloads carry no mergeability, so each check fetches the pull request and settles while it is `unknown`.
- Poll: fetches every open pull request.

### Issues, comments and workflow runs

Shaped like the webhooks of the same name, so a consumer never knows they come from a poll; swapping in webhooks changes only the source (#784).

- The first poll reads the open issues and fires each as `issues.opened`, and fires each listed run's current action: the last state lives in memory, so a restart re-emits current state. Comments already there do not fire.
- Later polls read issues `since` the newest `updated_at` seen. On an idle repo that URL and its etag stay the same, so every poll is a 304 and costs no rate limit (`tests/request-count.test.ts`).
- Comments are fetched only for issues and pull requests whose comment count rose, in one GraphQL query per poll.
- Sub-issues join that query for each issue whose `updated_at` moved, plus the epic it was last seen under, so an idle repo still costs nothing. The first poll reads every open epic's and fires each sub-issue as added. Keys are `<parent>:<sub>:<sub updated_at>`.
- GitHub leaves an issue untouched when it gains a blocked-by link or its blocker closes. So each poll also reads the open issue list the first poll read, one request per 100 open issues and a 304 while nothing changed, and fires `issues.edited` where an issue's count of open blockers changed (#1581, #1741, #1747).
- A response's `X-Poll-Interval` sets the least wait before the watcher's next poll. A low `X-RateLimit-Remaining` slows every call on the token (`client`).

### Main

- Each `main.*` event is a current value, not a change. It fires on the first read after its type gains a listener, then whenever the value differs from the one before. Read the first event to get the value now; `stream(gh, type)` gives the events as an async iterable for a machine input.
- A poll reads only the types something listens to (`PollContext.listens`), so a caller that needs `main.head` alone reads only `/commits/HEAD`.
- Webhooks: `workflow_run`, `push` and `issues` read every listened type again.

## Endpoint cache

`endpointCache({ github, repo })` polls any GET endpoint into a cache it owns, normalized as `{ byId, order }` by each item's `id`. It knows nothing of what the endpoints mean.

```ts
const cache = endpointCache({ github: async () => client, repo });
const unsubscribe = cache.subscribe(endpoint, state => {}, { interval: 60_000 });
cache.write(endpoint, item); // a pushed event adds or replaces an item
cache.remove(endpoint, id);
cache.get(endpoint);         // the cached copy, or undefined before the first read
```

The first subscriber hears the endpoint once it is fetched; a later one gets the cached copy at once. Callbacks fire on changes only. The endpoint is polled at the shortest interval its subscribers ask for, and no longer once the last one leaves. An answer that wraps its list takes `items` on the endpoint, e.g. `items: data => data.workflow_runs`. Writes before the first read are dropped: that read brings them.

`on(event, callback, { interval })` is `subscribe` with the endpoint in `presets` and an interval of a minute filled in: `pull_request` reads the open pull requests, `issues` the open issues, `workflow_run` the repository's runs. It shares the poll of a `subscribe` to the same endpoint.

With `streams: true` (and `gh`, the CLI), the cache follows each open pull request's event stream while the `pull_request` endpoint has a subscriber, as `GH` does above. Each streamed change reads the pull request and writes it into that cache, or removes it once closed, so subscribers hear it without a poll.
