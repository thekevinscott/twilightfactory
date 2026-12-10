# agent tests

These specs cover the [agent machine](../README.md), which runs one agent in a worktree until it has delivered. The issue, pull-request and scheduled machines enter it.

They are pure unit specs with no GitHub, git or processes. A table holds one case per branch of the machine's README, each an input and the state it must return. One more spec feeds the machine async inputs that change over time, as tf's loop does. They are for agents' own use and never run in CI (#2361).
