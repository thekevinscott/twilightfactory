# Agents

@packages/twilight-factory/docs/context.md

The import above explains how this repository works and why: merge by default, pull requests land in batches on a train, a failed batch splits until its culprit goes back to its agent, and a failing `main` gets fixed forward. Harnesses that don't expand `@` imports can print it with `tf context`. Read it, then follow the rules below.

## Red/green TDD

Every feature and fix starts with a failing test.

1. Write the new test first.
2. Run only that test and watch it fail on its assertion, not on a setup or import error.
3. Commit only the new or changed spec. That first commit's body ends with a `Red:` section: the spec's name and its quoted failure. tf opens the PR body with the first commit's body, so the failure lands there.
4. Write the code and commit it after. Don't run the spec again: the train's run is the green check.
5. Run lint and typecheck, commit, and move on. tf pushes your commits and opens the PR ready, and a train lands it once the full suite passes on the batch.

Work with no behaviour to test, such as docs or a refactor covered by existing specs, says so in one line under `Red:` instead. This is soft: nothing blocks a PR without it.

Specs are black box (#2367):

- Behaviour with no integration spec may be removed later, so everything that exists should have one.
- Specs go through public APIs only: the `tf` CLI, the mod and its pane, the review site and its `/api`, and tf's effects on GitHub and git. No spec imports a package's internals or calls one of its functions directly.
- Specs say nothing about how the code is built. A unit test whose behaviour can't be seen from outside gets no spec. Don't rewrite it as an integration test that reaches into a package.

Every spec file and every `describe` and `test` in it carries a leading `/** */` doc comment: what it checks, why it exists, and the issue it came from as `#N`. The file's comment opens the file, before its imports. The docs' internals pages show this prose (#1969), so write it for a reader who doesn't know the code. A new folder under `tests/specs/`, or a package with tests, gets a `README.md` beside them for its area's intro page. `packages/docs/tests/spec-prose.test.ts` fails on any test without one. It runs on every train in a step of its own, `SUITE=prose just test` (#2476).

Step 2 is the one local run we recommend. Run any other spec on GitHub Actions with `tf test` (#1650), below. It is a recommendation, not a rule: nothing blocks a local run. One local spec run can take minutes, and a fixer that ran fifteen in a row spent most of its hour on them (#1692). Never run the full suite locally: CI is the source of truth, and speed and memory numbers are only accurate there.

Run one test by its name with vitest's `-t` filter, or one file by its path:

```sh
just test -t 'It shows help'
just test tests/specs/reliability/basic.test.ts
```

To run specs off this box, which we recommend, `tf test` takes the same args. tf's loop pushes HEAD to a throwaway `tf-test/` ref, runs them there with `pr-tests.yml`, prints each failure and deletes the ref. It exits 1 when anything failed. These runs never count as runs on `main`.

Timing budgets live in `tests/budget/` and run only with `SUITE=budget just test`. CI runs them in the one tests job, in a step after the other specs, so their load doesn't move the budgets' numbers (#268, #2453).

Lint and typecheck locally are fine.

Spec files are named `<name>.test.ts`, with no numeric prefix.

A PR that modifies or deletes an existing file under `tests/specs/` must link the issue that asks for the behaviour change, with `Fixes #N` or `Refs #N`. For each changed or removed assertion, say which part of that issue it follows. Never weaken an assertion to make a test pass. Adding new spec files needs neither.

## Lint

`just install` sets up a pre-commit hook (lefthook) that runs Biome with every rule on over the staged files. It writes Biome's format and safe fixes into them and re-stages them, so every commit is formatted. CI runs no lint: the hook covers every commit (#1831).

- Never skip the hook: no `git commit --no-verify`, no `LEFTHOOK=0`. Fix the finding instead.
- To turn a rule off, do it in `biome.jsonc` with a one-line reason. For one site, use `// biome-ignore lint/<group>/<rule>: <reason>`.

## Pull requests

This repository merges by train (`merge = "train"` in `.twilightfactory.toml`, #1798). A pull request never lands on its own. tf merges the head of each open pull request into a `train` branch built from `main`, and opens one pull request from `train` into `main` with auto-merge on (`packages/state-machines/train/README.md`). `main` moves only when that batch passes its "Train tests" check, so it lands with a merge commit only on a green batch. A pull request opened or pushed while a train is testing waits for the next one, until one has waited 30 minutes: then they start another train from `main` together (#2217, #2618).

A train that fails doesn't land. tf splits its pull requests into two fix trains, `split-<the train's PR>-a` and `-b`, each tested with its own pull request into `main`. A half that passes lands. A half that fails splits again, until a fix train holds one pull request: the culprit. tf starts the culprit's pull-request agent with the failing tests and their messages from that run, so it can check its fix with `tf test`. Once it pushes, it rides the regular train again (#1805).

"Train tests" is the one required check. Don't add required checks or propose them.

Open every PR body with one or two plain sentences on what the PR does and why, before the `Fixes #N` line. tf's review view shows that summary.

Agents don't wait on CI, and they don't touch GitHub: tf's mod refuses them `gh` and `git push`. Write the spec and the fix, run lint and typecheck, and commit. tf pushes your commits and opens the PR ready. The next train tests it with the rest of its batch. If your pull request is the culprit of a failed train, your agent starts again with the failing tests.

- tf never turns on auto-merge for a pull request a train lands. The train's pull request has it, with a merge commit (#1802).
- A pull request that conflicts with `main` stays off the train until its agent merges `main` in.
- Don't commit work that isn't ready: tf pushes what you have committed when you finish.
- `pr-tests.yml` is an optional check that only Kevin dispatches. It runs only the specs a branch's diff against main touches (`.github/scripts/pr-tests.mjs` prints why), the full suite in four shards when the diff touches shared files, and nothing for docs. Specs and shards run twice, in parallel jobs, and each spec file added or changed runs three more times, so a timing flake fails there instead of on main. Each step is capped at 5 minutes. Never dispatch a run on `main`: under trains nothing runs there, and otherwise only `tf` does, because those runs belong to its state machine.

## Red main

With trains, `main` moves only on a green batch. tf still tests `main` one run at a time, with its newest head next, so every commit on it has been or is being checked (#2463). When a run fails, tf files a `red` issue for the commit it tested and its agent fixes it from that commit, one fixer at a time (#2464). A failed train is not a red `main`: it splits, and its culprit's agent fixes it.

- No agent and no orchestrator files issues for a red `main`, starts agents on it, or reports it to Kevin. tf files its fixer.
- If you find `main` broken while working on something else, keep to your own change. Don't fix `main` in your PR.

## Talking to Kevin

Keep the chatter down. This applies to the orchestrator and to every agent.

- Short replies. One thing at a time, and only what Kevin needs to act on.
- No status he didn't ask for.
- No lists of options unless he asks for them.
- Never ask him for permission. When the next step is clear, take it and say what you did.
- When Kevin asks for something to work, the orchestrator owns the outcome until it works. It diagnoses, files issues, starts agents and unsticks tf itself. Never hand back a diagnosis, a list of causes or a step for him to run.
- Report only the result: it works, with one line on what was done. Issues filed, root causes and workarounds go in the handoff doc and the issues, for Kevin to review on his own time.
- When a path is blocked, such as a permission denial or a gate, try the next one. Go to Kevin only when every path needs something only he can do, and then name that one action in one line.

## The orchestrator does no work itself

The orchestrator is the main Claude Code session Kevin talks to. It files issues and answers questions. All work goes through tf.

- It never makes a worktree, commits, pushes or opens a pull request.
- Any change, however small, becomes an issue. With auto-pickup on, tf's agents pick it up as filed. Add `claim` only to start one while auto-pickup is off.
- An agent's report is a claim, not a fact. Before filing or relaying it, check its premise against Kevin's decisions: his issues, this file and the machine READMEs. When it conflicts with one, assume the agent is wrong and restore his design (#1236).

## Subagents

When Kevin asks for agents on several issues, start them all at once, one per issue. This overrides any global limit of one shell-working subagent at a time: here agents run only single tests, lint and typecheck.

- Start them in parallel even when the issues touch the same file. Each keeps its diff to its own issue and rebases if another lands first.
- An agent may and should start subagents of its own. When its work splits into independent parts, it runs them in parallel, one subagent per part. The fixer splits main's failures this way (#1643).
- Its subagents never run tests on this box, not even single ones: they write code, lint and typecheck, and run any spec on Actions with `tf test` (#1651). The agent itself runs its one red spec locally. The box has run out of memory before.

## Running tf

`tf` in the main checkout opens Claude Code with tf's mod (`packages/twilight-factory/mod`). The mod starts tf's loop (`tf run`) as a systemd user service and draws the pane. `tf pi` opens the old Pi screen; its specs stay, so going back is one command.

## State machines

tf runs a set of state machines. On each tick a machine reads its inputs (GitHub, git, the OS), returns one state, and tf runs the action for that state. Machines only decide; they never act. The docs below are the source of truth. Read them, not this summary:

- [system](packages/state-machines/system/README.md): CI on `main`, without trains only; under trains it never runs.
- [issue](packages/state-machines/issue/README.md): one issue, from `claim` to PR or comment.
- [pull-request](packages/state-machines/pull-request/README.md): one PR: auto-merge, conflicts, new comments.
- [agent](packages/state-machines/agent/README.md): one agent in a worktree; issue, pull-request and scheduled enter it.
- [scheduled](packages/state-machines/scheduled/README.md): one agent in `agents/<name>/`, started on its cron.
- [train](packages/state-machines/train/README.md): with `merge = "train"`, builds the `train` branch and keeps its pull request into main. A failed train splits into fix trains until its culprit is found.

These move to the READMEs of the packages under `packages/state-machines/` (#770).

No pull request waits on Kevin, a state machine change included. It opens ready and rides a train like any other. Kevin reviews ad hoc, after the merge, and his feedback becomes new issues.

- Keep a machine change small: the machine's diff, its integration spec under `tests/specs/` and its doc, so it reads in one sitting when he gets to it. Land fetchers, fixtures, prompts and display in their own PRs.
- tf opens the PR body with your first commit's body. Start it with one short paragraph on what Kevin will see tf do differently. Write it from what he sees: no state names or machine inputs, and say it once. tf adds Before and After diagrams of each changed machine itself.
- Good: "tf starts an agent on every open issue by itself when auto-pickup is on, except ones labeled `icebox`. With auto-pickup off, you still add `claim` to start one."
- Bad: "The issue machine gains one input, the auto-pickup setting. An open, non-epic issue without claim used to WAIT; now it goes to AGENT when auto-pickup is on." It names states and inputs, and a second paragraph that says it again makes it worse.

## No stored state

tf stores no state. Everything is derived on each refresh from what already exists: GitHub (runs, PRs, issues, labels, comments, commit statuses), git (worktrees, branches, commits) and the OS (running processes). No in-memory record that decides what tf does, no JSON file, no database. A restart must change nothing. Screen-only state (selection, scroll, pane height) is the one exception. The `.state/` files in [agent](packages/state-machines/agent/README.md) are approved. Avoid any other stored state. When a change needs some, keep it small, say in the PR body's first paragraph what is stored and why, and let it merge like any other PR. Kevin reviews it after the merge.

## GitHub goes through `packages/gh`

Every GitHub read and write goes through `packages/gh`. See [its README](packages/gh/README.md).

- tf learns about GitHub from `gh`'s events (`gh.on(...)`). `gh` owns how and when it watches: webhook, or a poll with ETags.
- Never call GitHub per issue or pull request on a refresh.
- Never add a direct read to work around stale state. A stale event is a bug in `gh`; fix it there.

## Answer your own questions

tf exists so work doesn't wait on a human. When you hit a question, answer it yourself: derive it from the code, GitHub, git and the docs, pick the simplest choice that fits, and commit. Nobody will answer a question, so don't stop to ask, and never ask Kevin whether to proceed. Flag the decision with a review file (see Flags below), one line on why. An issue's agent never comments: with nothing to change it commits a review file that says why, and its pull request closes the issue. A pull request's agent writes `comment.md` only when there is nothing to change.

Never work around a decision Kevin made, and that holds for the fixer too. If a fix seems to need it, keep his design and find another fix. If none exists, flag the override at `level = 0` with one line on which decision it overrides.

Nothing waits on Kevin's approval, a state machine or stored-state change included. Every PR opens ready and rides a train, and he reviews after the merge.

## Flags

Nothing waits on review, so flag anything Kevin might want to find later. A flag is a file, never a marker in code, a commit message or a PR body. Write one per flag at `.tf/review/{hash}/comment.toml`, where `{hash}` is a short random hex name (`openssl rand -hex 4`), and commit it with the change:

```toml
target = "file"
commit = "8841ed66"
file = "packages/twilight-factory/src/tests-due.ts"
line = 14
column = 1
level = 3
comment = """
Changed: tf now gives up on a test run after 30 seconds, so a hung run no longer blocks the loop.
Why: A hung run stalled every agent behind it (#1423).
Risk: 30 seconds was picked without Kevin. If it is too short, slow but healthy runs count as failed.
Check: That no run on main times out.
"""
source = "issue #1423"
created = 2026-12-07T11:30:00Z
```

- `target`: what it is about: `pr`, `commit` or `file`.
- `commit`: the commit it refers to. `line` and `column` are positions at that commit, so they stay meaningful as the file changes.
- `file`, `line`, `column`: the path and position in it, when relevant.
- `level`: the priority, below.
- `comment`: markdown. Images it links sit in the same folder, beside `comment.toml`.
- `source`: who wrote it: the implementing agent by its name, `issue #N` or `pr #N`, or a review, as `review` and the run it came from, such as `review 2026-12-07T12:00:00Z`.
- `created`: when it was written, a TOML datetime.

Write `comment` for Kevin, who knows the design but not the code. Use plain words, with no state or input names. Write it in four labeled parts, each on its own line and one or two sentences long:

1. `Changed:` what tf now does differently, as he would see it;
2. `Why:` why the change was made: the issue and its reason;
3. `Risk:` why it is flagged: which rule or decision it touches, and what could go wrong if it is wrong;
4. `Check:` what he should check, or "nothing, for the record" when there is nothing to check.

The review card shows each part under its label, with `Check:` set apart (#2593).

Bad: "Pull-request machine change: an optional `feeder` input sends a feeder with no agent work to WAIT, so no SET_TO_AUTOMERGE and no STUCK under trains."

Good:

```text
Changed: Under trains, tf no longer turns on auto-merge for a pull request or marks it stuck.
Why: The train lands it instead (#1802).
Risk: It changes the pull-request machine. If it is wrong, a pull request left off every train would sit open without anything noticing.
Check: That every open pull request rides a train.
```

The level runs from 0, most important, to 4, least, like P0:

- `level = 0`: changes a state machine or stored state, or adds or changes a package in a `package.json`'s dependencies.
- `level = 1`: could break tf or lose work if wrong: auth, git history, or what gets pushed or merged.
- `level = 2`: a guess made without Kevin, or a test changed to fit an issue.
- `level = 3`: a workaround, a shortcut or a known gap.
- `level = 4`: minor, for the record.

When in doubt, flag it and pick the lower number. A flag never blocks a merge, and tf does nothing with it. Use `target = "pr"` with the branch's first commit when it concerns the whole PR, and `target = "file"` when it concerns one site.

Once Kevin has read it, the file gains who and when:

```toml
[reviewed]
by = "thekevinscott"
on = 2026-12-07T12:00:00Z
```

Find the unreviewed ones, or those from a threshold up:

```sh
grep -L '^\[reviewed\]' .tf/review/*/comment.toml
grep -l '^level = [01]' .tf/review/*/comment.toml
```

## Issues

When Kevin raises a bug, request, idea or follow-up, file a GitHub issue right away. Don't ask first.

- Quote Kevin where his words are fit for an issue, cleaned up as needed; otherwise paraphrase. Never put profanity in issues. Add links, run IDs or file paths as context.
- One concern per issue.
- Questions that only ask for information don't need an issue.

## Worktrees

The main checkout stays on `main`. Never switch branches there: the global `tf` command runs from it.

Do all work in a worktree under `.worktrees/`. Work on issue N is always `.worktrees/issue-<N>` on branch `issue-<N>`: tf and the mod find an issue's agent and PR by that name (#701).

```sh
git worktree add .worktrees/issue-<N> -b issue-<N> origin/main
```

To resolve conflicts in an issue's PR, work in that issue's worktree; don't make a copy. A worktree with no issue gets a name that says what it is.

Never use `git stash`. Every worktree of a repo shares one stash, so a `git stash pop` can apply and drop another agent's entry. Commit work in progress on your branch instead.

Once a PR merges, tf removes its worktree, so start each next change in a new worktree from `origin/main`.

To remove one, `cd` to the main checkout first, then `git worktree remove .worktrees/<branch>`.
