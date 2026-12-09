# gh tests

Specs for packages/gh, the one place tf talks to GitHub. They run the client in-process: most replay recorded fixtures through the test proxy (`proxySession`), and some pass a hand-written fetch. Webhooks are delivered as signed payloads to `receive`, and `gh event listen` is a bash stand-in. Many count requests, since every call spends a rate limit tf and its agents share.
