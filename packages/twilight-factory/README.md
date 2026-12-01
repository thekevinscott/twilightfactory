# twilightfactory-cli

A daemon per git repo, used from inside the Pi coding agent. It watches the default branch on
the remote, runs configured shell commands when the head moves or on a timer,
creates worktrees for local agents, and keeps the latest GitHub Actions run
of each workflow on that branch. Nothing here pushes.

## Build

Node 24 and pnpm. Bare `tf` also needs `pi` (the Pi coding agent) on PATH.

```sh
pnpm --dir packages/twilight-factory install
pnpm --dir packages/twilight-factory run build
```

`pnpm-workspace.yaml` here only tells pnpm not to run the build scripts of
two packages that come in with Pi's types. Do not pass `--ignore-workspace`:
pnpm then skips that file and the install exits with an error.

## Run

Every command acts on the git repo in the current directory. Install the
`tf` command once, linked to this folder so rebuilds are picked up:

```text
pnpm add -g /path/to/twilightfactory/packages/twilight-factory
```

Commands:

```text
tf daemon           run the daemon in the foreground
tf                  open pi with the factory extension
tf status           print the same summary as text
tf run <action>     run a configured action now, prints the run id
tf log <run id>     print an action run's output
tf agent "<prompt>" create an agent worktree
tf stop             stop the daemon
```

All but `daemon` and `stop` find the daemon for the repo and start one in the
background if none is running. A background daemon stays up until `stop`.

## Inside pi

Bare `tf` makes sure the daemon is up, then starts your installed `pi` in the
repo root with `dist/extension.js` loaded. Your Pi login and settings apply.
Options after `tf` go to pi, for example `tf --no-session`. The first one
must start with a dash, so a mistyped command is never sent to a model as a
prompt.

Above the editor the extension shows the watched branch and head, the poll
and timer intervals, the latest result of each action, and a count of
workflow runs. Failed actions and failed workflow runs are in red, one line
each. It updates as the daemon records things.

Commands:

```text
/tf-status            the same summary as tf status
/tf-run [action]      run an action; no name opens a picker
/tf-log [run id]      show a run's log; no id opens a picker of recent runs
/tf-agent [prompt]    create an agent worktree; no prompt asks for one
```

What these print goes into the Pi session but is not sent to the model. If
the daemon stops while pi is open, run `tf status` in a shell and then
`/reload` in pi.

## Config

`.twilightfactory.toml` at the repo root. Every key is optional; without the
file tf runs on the defaults.

```toml
poll_ms = 60000                  # how often tf polls pull requests
refresh_ms = 60000               # how often tf refreshes its status and the state of main
interval_ms = 3600000            # wait after a passing run on main before testing again
measured_interval_ms = 86400000  # how often tf forces a measured run
review_chunk_size = 1000         # unreviewed lines that fill the review bar
after_pull = "pnpm --dir packages/twilight-factory run build"  # run at the repo root after tf fast-forwards main
```

The defaults are the values above, except `after_pull`, which has none.
`interval_ms` and `measured_interval_ms` are not checked; tf assumes the
measured interval is longer than the plain one and a multiple of it. See
`docs/state-machines/main.md` for where they apply.

`poll_ms` and `refresh_ms` are read when tf starts. The other keys are read
again each time they are used. `TF_POLL_MS`, `TF_REFRESH_MS` and
`TF_REVIEW_MAX_LOC` override `poll_ms`, `refresh_ms` and `review_chunk_size`.

A file that is not TOML, or a key with a value of the wrong type, shows as an
error in the status and holds tf back until it is fixed. An unknown key only
shows a warning in the pane; tf applies the keys it knows.

## GitHub Actions

The daemon runs `gh run list` for the watched branch and keeps the latest run
of each workflow: name, status, conclusion, head and url. It only reads; it
never starts, reruns or cancels a workflow. It asks at the poll interval, but
not more than once a minute. `gh` picks the repo from the git remotes the way
it does in a shell. If the remote is not GitHub, or `gh` is missing or not
logged in, `tf status` says so in one line under `workflows` and the rest
carries on.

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

## Where things are kept

`$XDG_STATE_HOME/twilightfactory/<hash of repo path>/` (default
`~/.local/state`), one JSON file per record:

```text
records/events/<id>.json
records/actions/<id>/run.json   and output.log
records/agents/<id>/run.json
records/workflows/<workflow id>.json
daemon.socket  daemon.lock  daemon.stderr
```

The daemon reads the records back with dirsql (tables `events`,
`action_runs`, `agent_runs`, `workflow_runs`). The socket is in
`$XDG_RUNTIME_DIR/twilightfactory/`.

## Agents: not finished

`agent` fetches the default branch, creates
`.worktrees/agent-<id>` on a new branch `twilightfactory/agent-<id>`, records
it, and stops. The agent itself is not run. botbox is a Python library with no
command line, and this daemon is not Python, so there is nothing to call.

## Try it on a throwaway repo

```sh
git init --bare -b main /tmp/tf/origin.git
git clone /tmp/tf/origin.git /tmp/tf/work
cd /tmp/tf/work
printf 'poll_seconds = 2\n\n[[action]]\nname = "date"\ncommand = "date"\non = ["head"]\n\n[[action]]\nname = "fail"\ncommand = "false"\non = ["head"]\n' > twilightfactory.toml
git add twilightfactory.toml
git commit -m first
git push origin main
tf status
git commit --allow-empty -m second
git push origin main
tf status
tf
tf stop
```

The second `status` shows a `head` event, `date` passed and `fail` failed.
