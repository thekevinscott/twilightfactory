# pull-request tests

These specs cover the [pull-request machine](../README.md), which runs one open pull request: auto-merge, merge conflicts, new comments and a failed train naming it the culprit.

They are pure unit specs with no GitHub, git or processes. A table holds one case per branch of the machine's README, each an input and the state it must return. Two more specs feed the machine async inputs that change over time, as tf's loop does. They are for agents' own use and never run in CI (#2361).
