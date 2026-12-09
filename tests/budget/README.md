# budget tests

Timing budgets: how fast tf starts, answers `tf state`, queues GitHub calls, and how few rate-limited calls it makes while idle. They run only with `SUITE=budget`, one file at a time, and CI gives them a runner of their own so other specs' load doesn't move their numbers (#268). Each logs its measurements to the CI log, so a limit can be ratcheted down from real numbers. pr-tests.yml runs them only when a budget or a shared file changes.
