# twilight-gh

The GitHub calls twilightfactory needs, one function each, on Octokit. Every function takes a client from `client(token)` and the repo as `owner/name`.

| Function | Call |
|---|---|
| `lastRun(github, repo)` | newest run of `tests.yml` on main |
| `lastMeasuredRun(github, repo)` | newest of the last 100 runs whose title has `(measured)` |
| `head(github, repo)` | `GET /repos/{repo}/commits/HEAD` |
| `openRedIssue(github, repo)` | open issues labelled `red` |
| `startRun(github, repo, kind)` | dispatch `tests.yml` on main with `kind=plain\|measured` |
| `fileIssue(github, repo, run)` | create an issue labelled `red` |
| `confirmFix(github, repo)` | dispatch `tests.yml` with the kind of the newest red run, for the fixing agent |

The workflow must set `run-name: Tests (${{ inputs.kind }})` so measured runs can be told apart.

## Events

`GH` turns GitHub changes into events. Subscribe with `on`; there are no sources to define and nothing to start. `GH` knows how to watch each family of events, by poll and by webhook, and starts watching a family when its first listener subscribes.

```ts
const gh = new GH({ github, repo });
gh.on("pull_request", event => {});        // any pull request change: opened, edited, closed, conflicted
gh.on("pull_request.opened", event => {}); // only creations
// event.type, event.key, event.data, event.via ("poll" | "webhook")
```

Every event `on` supports:

| Type | Webhook | Poll | Default interval | Data |
|---|---|---|---|---|
| `pull_request.opened` | `pull_request.opened` | pull request list, by `updated` | `interval` (60s) | `{ number, nodeId, title, url, draft, author, head, base }` |
| `pull_request.edited` | `pull_request.edited` | pull request list, by `updated` | `interval` (60s) | the same |
| `pull_request.closed` | `pull_request.closed` | pull request list, by `updated` | `interval` (60s) | the same plus `merged` |
| `pull_request.conflicted` | `push` to the default branch; `pull_request` `closed` (merged), `opened`, `synchronize`, `reopened` | open pull requests, each fetched | `interval` (60s) | the same plus `headSha` |

A listener on a family (`pull_request`) hears every type under it. `on` returns the unsubscribe; a family nobody listens to is not polled, and its webhooks are ignored.

Options: `github` (a client from `client(token)`, which sends ETags back so an unchanged poll is a free 304), `repo` as `owner/name`, `secret`, `interval`, `intervals`, `maxBackoff`, `remember`, `retries`, `delay`, `onError`.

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

- Interval: `intervals["pull_request.opened"]` (a type or a family) wins, then the definition's `interval`, then `interval` (default 60s). Types that share a definition poll at the shortest interval set for any of them. The first poll waits one interval.
- Backoff: a failed poll doubles the wait, up to `maxBackoff` (default 15 minutes), and a success returns to the interval. A rate-limited poll waits for the limit's reset.
- Retries: `settle(read, settled)` reads again while `settled` is false, up to `retries` times (default 5), `delay` ms apart (default 2000), in a webhook. A poll reads once; the next poll reads again.
- Webhook and poll both run while something listens; the poll catches webhooks that never arrive.

- Queue: webhooks and polls feed one in-process queue ([p-queue](https://github.com/sindresorhus/p-queue), one handler at a time, in arrival order), so a webhook that never arrives is caught by the next poll.
- Dedupe: an event fires once per `type` + `key`, whether by webhook or poll. The last 10,000 keys are kept in memory (`remember`), so a restart can fire a change again.
- Webhooks: `receive(delivery)` takes one delivery, its signature checked by [@octokit/webhooks](https://github.com/octokit/webhooks.js) against `secret`. Without `secret`, events come from polls only and `receive` rejects. A webhook that needs more than its payload fetches it; the delivery is acknowledged first.
- `idle()` resolves once the polls and webhooks under way are handled. `stop()` stops polling and drains the queue.

### Pull requests

- Keys: opened `<number>`, closed `<number>:<closed_at>`, edited `<number>:<hash of title, body, base>`, conflicted `<number>:<head sha>`, so one push fires a conflict at most once.
- Poll: one read of the pull request list, by `updated`, for opened, edited and closed. Opened comes from `created_at` and closed from `closed_at`, both at or after the last poll (less a minute for clock skew). Edited is a change in title, body or base from the last poll.
- The first poll fires nothing and records a baseline, so a restart does not replay every pull request. Changes made while nothing was watching are missed.

`pull_request.conflicted` is an open pull request that is not a draft and conflicts with its base (`mergeable_state` `dirty`).

- Webhooks: a push to the default branch or a merged pull request checks every open pull request; `opened`, `synchronize` and `reopened` check that one. Payloads carry no mergeability, so each check fetches the pull request and settles while it is `unknown`.
- Poll: fetches every open pull request. Unlike the others, the first poll fires.
