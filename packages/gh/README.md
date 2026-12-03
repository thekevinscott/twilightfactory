# twilight-gh

The GitHub calls twilightfactory needs, one function each, on Octokit. Every function takes a client from `client(token)` and the repo as `owner/name`.

| Function | Call |
|---|---|
| `startRun(github, repo, kind)` | dispatch `tests.yml` on main with `kind=plain\|measured` |
| `fileIssue(github, repo, run)` | create an issue labelled `red` |

What main's machine reads comes from `GH` events (`main.*`, below). To confirm a fix, take the kind of `main.red_run` with `runKind` and call `startRun`.

The workflow must set `run-name: Tests (${{ inputs.kind }})` so measured runs can be told apart.

## Events

`GH` turns GitHub changes into events. Subscribe with `on`; there are no sources to define and nothing to start. `GH` knows how to watch each family of events, by poll and by webhook, and starts watching a family when its first listener subscribes.

```ts
const gh = new GH({ github, repo });
gh.on("pull_request", event => {});        // any pull request change: opened, edited, closed, conflicted
gh.on("pull_request.opened", event => {}); // only creations
// event.type, event.key, event.data, event.via ("poll" | "webhook")
```

| Type | Data |
|---|---|
| `pull_request.opened` | `{ number, nodeId, title, url, draft, author, head, base }` |
| `pull_request.edited` | the same |
| `pull_request.closed` | the same plus `merged` |
| `pull_request.conflicted` | the same plus `headSha` |

| `main.run` | the newest run of `tests.yml` on main that tested (cancelled and skipped runs don't), or `null`; a job timeout reads as `timed_out` |
| `main.measured_run` | the same among runs whose title has `(measured)` |
| `main.red_run` | the newest failed or timed-out run, or `null` |
| `main.head` | the sha of `HEAD` |
| `main.red_issues` | the numbers of open issues labelled `red` |

A listener on a family (`pull_request`) hears every type under it. `on` returns the unsubscribe; a family nobody listens to is not polled, and its webhooks are ignored.

Options: `github` (a client from `client(token)`, which sends ETags back so an unchanged poll is a free 304), `repo` as `owner/name`, `secret`, `interval` between polls in ms (default 60s; the first poll waits one interval), `remember`, `retries` and `delay` for conflict checks, `onError`.

- Queue: webhooks and polls feed one in-process queue ([p-queue](https://github.com/sindresorhus/p-queue), one handler at a time, in arrival order), so a webhook that never arrives is caught by the next poll.
- Dedupe: an event fires once per `type` + `key`, whether by webhook or poll. The last 10,000 keys are kept in memory (`remember`), so a restart can fire a change again.
- Webhooks: `receive(delivery)` takes one delivery, its signature checked by [@octokit/webhooks](https://github.com/octokit/webhooks.js) against `secret`. Without `secret`, events come from polls only and `receive` rejects. A webhook that needs more than its payload fetches it; the delivery is acknowledged first.
- `idle()` resolves once the polls and webhooks under way are handled. `stop()` stops polling and drains the queue.

### Pull requests

- Keys: opened `<number>`, closed `<number>:<closed_at>`, edited `<number>:<hash of title, body, base>`, conflicted `<number>:<head sha>`, so one push fires a conflict at most once.
- Poll: one read of the pull request list, by `updated`, for opened, edited and closed. Opened comes from `created_at` and closed from `closed_at`, both at or after the last poll (less a minute for clock skew). Edited is a change in title, body or base from the last poll.
- The first poll fires nothing and records a baseline, so a restart does not replay every pull request. Changes made while nothing was watching are missed.

`pull_request.conflicted` is an open pull request that is not a draft and conflicts with its base (`mergeable_state` `dirty`).

- Webhooks: a push to the default branch or a merged pull request checks every open pull request; `opened`, `synchronize` and `reopened` check that one. Payloads carry no mergeability, so each check fetches the pull request, reading again up to `retries` times (default 5), `delay` ms apart (default 2000), while it is `unknown`.
- Poll: fetches every open pull request and does not wait on `unknown`; the next poll reads it again. Unlike the others, the first poll fires.

### Main

- Each `main.*` event is a current value, not a change. It fires on the first read after its type gains a listener, then whenever the value differs from the one before. Read the first event to get the value now; `stream(gh, type)` gives the events as an async iterable for a machine input.
- A type gaining a listener polls at once, and a poll reads only the types something listens to: a caller that needs `main.head` alone reads only `/commits/HEAD`.
- Webhooks: `workflow_run`, `push` and `issues` read again every listened type.
