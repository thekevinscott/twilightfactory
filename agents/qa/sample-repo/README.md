# QA sample repo

The seed for `thekevinbot/sample-repo`, a sandbox tf runs on for QA (#282, #1117).

- `seed/` is the repo's content: two fast specs, `tests.yml` and an AGENTS.md.
- `labels.json` holds tf's labels.
- `apply.sh` resets the sandbox. It closes open pull requests and issues, commits the seed onto `main`, creates the labels, turns on auto-merge and removes branch protection from `main`, which earlier resets set (#1808).

```sh
agents/qa/sample-repo/apply.sh            # thekevinbot/sample-repo
agents/qa/sample-repo/apply.sh owner/repo # another sandbox
```

It needs `gh` signed in as an admin of the sandbox and SSH push access.
