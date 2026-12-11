# system tests

These specs cover the [system machine](../README.md), which watches CI on `main` and dispatches one test run for each new head.

They are pure unit specs with no GitHub. A table holds one case per branch of the machine's README, each an input and the state it must return. One more spec feeds the machine async inputs that change over time, as tf's loop does. They are for agents' own use and never run in CI (#2361).
