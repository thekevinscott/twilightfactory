# twilightfactory-cli

`tf`: Claude Code with the twilight factory mod. Run it in a repo's main
checkout. About once a minute it reads GitHub and acts: it
dispatches tests on each new head of `main`, turns on auto-merge for every open pull request, and starts agents for
conflicts and spec changes. `tf context` explains the process it serves.

## Build

Node 24 and pnpm. Pi comes in as a dependency.

```sh
pnpm --dir packages/twilight-factory install
pnpm --dir packages/twilight-factory run build
```

`pnpm-workspace.yaml` here only tells pnpm not to run the build scripts of
two packages that come in with Pi's types. Do not pass `--ignore-workspace`:
pnpm then skips that file and the install exits with an error.

## Run

Install the `tf` command once, linked to this folder so rebuilds are picked
up:

```text
pnpm add -g /path/to/twilightfactory/packages/twilight-factory
```

```text
tf            open Claude Code with tf's mod, in the repo in the current directory
tf run        run tf's loop alone, with no screen
tf pi         open Pi with the factory extension, the screen tf used before Claude Code
tf context    print what twilight factory is, how it works and the rules agents follow
```

`tf` needs `claude` on `PATH`. The mod (`mod/`) starts the loop, `tf run`, as
a systemd user service, one per repository, and shows its state in a pane.

Under `tf pi`, agents run through Claude (`pi-claude-bridge`);
tf keeps a copy of Claude's binary in `.cache/` so reinstalling
`node_modules` under a running tf does not break it.

## GitHub sign-in

tf takes the first token it finds: `GH_TOKEN`, `GITHUB_TOKEN`, `gh auth
token`, then `$XDG_CONFIG_HOME/twilightfactory/github-token` (default
`~/.config`). With none, it signs in through GitHub's device flow, which needs
`TF_GITHUB_CLIENT_ID`, and saves the token to that file.

The review site's key, in the URL `tf review-server` prints, comes from
`review-secret` in the same folder, which tf makes on first use. Delete it to
turn away every page the old key opened.

## What tf does

Each time one of its inputs changes, and every `refresh_ms`, the state machine
(`packages/state-machines/system/README.md` at the repo root) decides whether to dispatch `tests.yml` on `main`
or wait. Separately, tf watches pull requests:

- a newly opened pull request gets auto-merge (merge commit);
- a conflicted one, or one with new comments, gets an agent in its worktree (`packages/state-machines/pull-request/README.md`);
- a merged one fast-forwards the main checkout, runs `after_pull` (then
  reloads tf in place when that rebuilt tf's own code), removes
  worktrees under `.worktrees/` whose branch has merged.

## In Pi (`tf pi`)

Above the editor:

- the status row: the state of `main` (tests due, running, failing, fixing, stuck),
  and the release button;
- the pane of open issues and pull requests, with the issues agents are
  working on marked. Arrow keys move, Enter opens, Escape leaves. From the
  pane you can open an issue, start an agent on it, start a run by hand, open
  the fixer's session, or cut a release from main's head.

`/flakes` starts the flake auditor: an agent that reads the `tests.yml`
history on `main` and the specs, finds flaky tests, and fixes the root cause
of each in its own issue and pull request. It leaves a red `main` alone.

## Where state comes from

tf stores no state. Each refresh derives everything from GitHub (runs, pull
requests, issues, labels, commit statuses), git (worktrees, branches,
commits) and the running processes. A restart changes nothing.
Its only files are the GitHub token and app config, the cached Claude
binary, and Node's compile cache under `$XDG_CACHE_HOME/twilightfactory/`.

## Config

`.twilightfactory.toml` at the repo root. Every key is optional; without the
file tf runs on the defaults.

```toml
poll_ms = 60000                  # how often tf checks open pull requests for conflicts
refresh_ms = 60000               # how often tf reruns main and the issue agents on a timer
watch_ms = 5000                  # how often tf polls each GitHub input of its machines
after_pull = "pnpm --dir packages/twilight-factory run build"  # run at the repo root after tf fast-forwards main
worktree_setup = "just install"  # run in each agent worktree tf creates, before the agent starts
merge = "main"                   # "train" lands pull requests through the train branch (state-machines/train)
package_reviewers = ["kevin"]    # asked to review a pull request whose agent commits change a package.json

[review.server]                  # passed through to Vite's server options for the review site
host = "myhost"                  # binds this host and shows http://myhost:<port>/ (default 127.0.0.1)
```

The defaults are the values above, except `after_pull`, `worktree_setup` and `package_reviewers`, which have none.

tf asks `package_reviewers` for a review when it pushes an agent's commits that change a `package.json`, on that
pull request only: never on a train, split or fork pull request. Nothing waits on the review.

`.twilightfactory.local.toml`, next to it, is read over it key by key and is
gitignored. Values that belong to one machine, like the review server's
`host`, go there. `[review.server]` keeps the port derived from the checkout,
between 30000 and 30999, unless it sets `port`. `port = 0` takes any free port and prints it; each
`tf review-server` then starts its own server rather than reusing one.

`poll_ms`, `refresh_ms` and `watch_ms` are read when tf starts. The other keys
are read again each time they are used. `TF_POLL_MS`, `TF_REFRESH_MS`
and `TF_WATCH_MS` override `poll_ms`, `refresh_ms` and `watch_ms`.

A file that is not TOML, or a key with a value of the wrong type, shows as an
error in the status and holds tf back until it is fixed. An unknown key only
shows a warning in the pane; tf applies the keys it knows.

## Starting test runs as a GitHub App

With `$XDG_CONFIG_HOME/twilightfactory/github-app.json` (default
`~/.config`), tf starts `tests.yml` runs as that app, so they show the app as
the actor. Everything else still uses your token. Without the file, runs start
with your token. If the file is there but unusable, the status at the top shows the error
and nothing is started.

```json
{ "appId": 123456, "installationId": 7890123 }
```

The key is read from `github-app.pem` next to it, or from `privateKeyPath`
(relative to the config file). The app needs Actions: read and write. To set up
main's branch rules for trains it also needs Administration: read and write,
which the repository's owner approves on install.
