# twilightfactory-cli

`tf`: the Pi coding agent with the twilight factory extension. Run it in a
repo's main checkout. About once a minute it reads GitHub and acts: it
dispatches tests on `main` when they are due, starts a fixer agent when a run
fails, turns on auto-merge for every open pull request, and starts agents for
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
tf            open Pi with the factory extension, in the repo in the current directory
tf context    print what twilight factory is, how it works and the rules agents follow
```

Agents run through Claude (`pi-claude-bridge`);
tf keeps a copy of Claude's binary in `.cache/` so reinstalling
`node_modules` under a running tf does not break it.

## GitHub sign-in

tf takes the first token it finds: `GH_TOKEN`, `GITHUB_TOKEN`, `gh auth
token`, then `$XDG_CONFIG_HOME/twilightfactory/github-token` (default
`~/.config`). With none, it signs in through GitHub's device flow, which needs
`TF_GITHUB_CLIENT_ID`, and saves the token to that file.

## What tf does

Each time one of its inputs changes, and every `refresh_ms`, the state machine
(`docs/state-machines/main.md` at the repo root) decides whether to dispatch `tests.yml` on `main` (plain or measured),
start the fixer, or wait. Separately, tf watches pull requests:

- a newly opened pull request gets auto-merge (merge commit);
- a conflicted one gets a conflict resolver agent;
- a merged one fast-forwards the main checkout, runs `after_pull` (then
  reloads tf in place when that rebuilt tf's own code), removes
  worktrees under `.worktrees/` whose branch has merged, and starts the spec
  reviewer if it changed files under `tests/specs/`.

## In Pi

Above the editor:

- the status row: the state of `main` (tests due, running, fixing, stuck),
  the review bar and the release button;
- the pane of open issues and pull requests, with the issues agents are
  working on marked. Arrow keys move, Enter opens, Escape leaves. From the
  pane you can open an issue, start an agent on it, start a run by hand, open
  the fixer's session, or cut a release from the last green commit.

`/review` reviews the diff on `main` since the last review. Reviews are
markdown files under `reviews/` in the repo; the review bar counts the lines
changed on `main` since the newest one.

`/flakes` starts the flake auditor: an agent that reads the `tests.yml`
history on `main` and the specs, finds flaky tests, and fixes the root cause
of each in its own issue and pull request. It leaves a red `main` to the fixer.

## Where state comes from

tf stores no state. Each refresh derives everything from GitHub (runs, pull
requests, issues, labels, commit statuses), git (worktrees, branches,
commits, `reviews/`) and the running processes. A restart changes nothing.
Its only files are the GitHub token and app config, the cached Claude
binary, and Node's compile cache under `$XDG_CACHE_HOME/twilightfactory/`.

## Config

`.twilightfactory.toml` at the repo root. Every key is optional; without the
file tf runs on the defaults.

```toml
poll_ms = 60000                  # how often tf checks open pull requests for conflicts
refresh_ms = 60000               # how often tf reruns main, the issue agents and the review bar on a timer
watch_ms = 5000                  # how often tf polls each GitHub input of its machines (docs/state-machines/listeners.md)
webhooks = false                 # take the repo's webhooks through `gh webhook forward`; then poll only every poll_ms
interval_ms = 3600000            # wait after a passing run on main before testing again
measured_interval_ms = 86400000  # how often tf forces a measured run
review_chunk_size = 1000         # unreviewed lines that fill the review bar
after_pull = "pnpm --dir packages/twilight-factory run build"  # run at the repo root after tf fast-forwards main

[agents]
auto = false                     # auto mode: tf starts an agent on each ready open issue by itself
skip_labels = ["icebox"]         # issues with any of these labels never get an agent in auto mode
max_running = 3                  # auto mode starts no agent while this many agents (any kind) are at work
```

The defaults are the values above, except `after_pull`, which has none.
`webhooks` needs the `cli/gh-webhook` extension (`gh extension install cli/gh-webhook`)
and a `gh` login with admin on the repo.
The status row's menu turns `auto` on and off; it rewrites only that line.
`interval_ms` and `measured_interval_ms` are not checked; tf assumes the
measured interval is longer than the plain one and a multiple of it. See
`docs/state-machines/main.md` for where they apply.

`poll_ms`, `refresh_ms`, `watch_ms` and `webhooks` are read when tf starts. The other keys
are read again each time they are used. `TF_POLL_MS`, `TF_REFRESH_MS`,
`TF_WATCH_MS`, `TF_WEBHOOKS` (`1` or `0`) and `TF_REVIEW_MAX_LOC` override
`poll_ms`, `refresh_ms`, `watch_ms`, `webhooks` and `review_chunk_size`.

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
(relative to the config file). The app needs Actions: read and write.
