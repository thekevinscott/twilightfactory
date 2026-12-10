# budget tests

Budgets: how fast tf starts, answers `tf state` and queues GitHub calls, how few rate-limited calls it makes while idle, and how much memory its loop and the processes it spawns hold (#2236), and how fast the review page paints beside a long chat (#2293). They run only with `SUITE=budget`, one file at a time, and CI gives them a runner of their own so other specs' load doesn't move their numbers (#268). Each logs its measurements to the CI log, so a limit can be ratcheted down from real numbers. pr-tests.yml runs them only when a budget or a shared file changes.
