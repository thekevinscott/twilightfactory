# QA sample repo

The seed for `thekevinbot/sample-repo`, a sandbox tf runs on for QA (#282, #1117).

- `seed/` is the repo's content: two fast specs, `tests.yml`, the "Main is green" gate and its rechecks, and an AGENTS.md.
- `labels.json` holds tf's labels.
- `apply.sh` resets the sandbox. It closes open pull requests and issues, commits the seed onto `main` with tf's current `main-is-green.mjs`, creates the labels, turns on auto-merge and requires "Main is green" on `main`.

```sh
agents/qa/sample-repo/apply.sh            # thekevinbot/sample-repo
agents/qa/sample-repo/apply.sh owner/repo # another sandbox
```

It needs `gh` signed in as an admin of the sandbox and SSH push access. Branch protection needs the repo to be public, or on a paid plan.
