# train tests

These specs cover the [train machine](../README.md), which under `merge = "train"` builds the `train` branch from the open pull requests and keeps its pull request into `main`.

They are pure unit specs with no GitHub or git. A table holds one case per branch of the machine's README, each an input and the state it must return. One more spec feeds the machine async inputs that change over time, as tf's loop does. They are for agents' own use and never run in CI (#2361).
