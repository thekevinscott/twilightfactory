# gh tests

These specs cover `twilight-gh` ([README](../README.md)), the package every GitHub read and write in tf goes through. It holds one function per GitHub call tf needs, and `GH`, which turns GitHub changes into events by poll and by webhook. They are unit specs for agents' own use and never run in CI (#2361).

The specs never reach GitHub. Each one hands its client a fake `fetch`, uses the fakes in `fake-repo.ts` and `fake-pulls.ts`, or replays a recorded fixture under `tests/fixtures/gh/` through the test proxy (`proxySession`, set up by `tests/setup.ts`). Each answers like GitHub and records each request. Most specs assert on those requests as well as on the result: tf and every agent share one token's rate limit, so how many calls a poll costs is part of the behaviour.
