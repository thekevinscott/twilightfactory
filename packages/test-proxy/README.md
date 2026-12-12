# test-proxy

An HTTPS proxy for tests whose code under test runs in a child process, so in-process mocks (nock, MSW) can't reach it. Code in the test's own process can use the same fixtures through `session.fetch`. Built on [mockttp](https://github.com/httptoolkit/mockttp), which does the TLS interception and per-request events.

```ts
import { launch, startProxy } from 'test-proxy';

const proxy = await startProxy(); // { mode: "record", recordings: dir } or { mode: "live" } to pass through
const session = proxy.session('tests/fixtures/run'); // a fixture folder; each session sees only its own traffic
launch(terminal, ['node', 'cli.js'], session, { env: { GH_TOKEN: 'x' } });
const dispatch = await session.next(({ method }) => method === 'POST');
new Octokit({ request: { fetch: session.fetch } }); // in-process: undici's fetch, routed through the session
session.requests; // [{ method, url, authorization, headers, body }]; headers by lowercase name
session.reset(); // forgets its requests and restarts its @<n> sequences, as for the next test on a shared loop
await proxy.stop();
```

`startProxy({ refuse })` takes `(request, headers) => reason | undefined`. A request it names a reason for is still answered, and `proxy.refused()` returns each as `<reason>: <method> <url>` once. tf's `tests/setup.ts` fails a spec on any.

Fixture folders hold `<host>/<path>.json` (answers 200) and `<host>/<path>.<status>.json` (answers that status; `000` never answers). A request with no fixture gets a 502 naming the URL.

After the path's last segment, a file name can add, in this order:

- `#<operation>`: only GraphQL requests with this operation name (`operationName`, or the name of the first operation in the query, after any fragments).
- `?<query>`: only requests carrying these params, in any order and among others. For GraphQL, the request's variables count as params.
- `@<n>`: one step of a sequence. Steps answer one per request, in order, and the last one repeats. Each session counts its own.
- `~<ms>`: answer only after that many milliseconds, as a slow server would.

The most specific file wins: an operation beats none, then more params beat fewer. With no narrower match, `<path>.json` answers, so a query string falls back to the bare path.

```text
api.github.com/
  graphql.json                              # any GraphQL request with no better match
  graphql#EnableAutoMerge.json              # mutation EnableAutoMerge
  graphql#ClosingIssues.json                # query ClosingIssues, any variables
  graphql#ClosingIssues?number=42.json      # query ClosingIssues with $number = 42
  repos/o/r/pulls.json                      # /pulls, /pulls?state=open
  repos/o/r/pulls?state=closed.json         # /pulls?state=closed&per_page=100
  repos/o/r/pulls/7@1.json                  # first request: mergeable_state dirty
  repos/o/r/pulls/7@2.json                  # every later one: clean
  repos/o/r/pulls/8@2.404.json              # a step can carry a status too
  repos/o/r/rulesets@1~5000.json            # first request: answers five seconds late
llm.fixture/v1/chat/
  completions@1.json                        # turn 1: a tool call
  completions@2.json                        # turn 2 on: stop
```

A `<fixture>.headers.json` next to a fixture file holds response headers for it, e.g. `issues.403.headers.json` with `{"x-ratelimit-remaining": "0"}`.

A `<fixture>.delay.json` next to a fixture file holds the ms to wait before answering, and wins over a `~<ms>` in its name, e.g. `pulls/7@1.delay.json` with `9000`, to stall the first answer past a client's timeout. The request is logged when it arrives.

Shells treat `?` and `#` specially, so quote these paths. A param value can't hold `/`.

`session.env` sets `HTTPS_PROXY`, `HTTP_PROXY`, `NODE_USE_ENV_PROXY`, `NODE_EXTRA_CA_CERTS` and `SSL_CERT_FILE`, which covers Node, curl and Go programs like `gh`. The proxy tells sessions apart by mockttp's `metadata` proxy credentials, so one proxy serves every test in a file.
