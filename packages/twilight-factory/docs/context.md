# Twilight Factory

This repository is run by twilight factory (`tf`). Read this before you act on anything here.

## The philosophy

Kevin never wants to be the bottleneck. Agents write code faster than he can review it, and a CI run per pull request is too slow to wait on. So tf removes review and tests pull requests in batches.

- **Merge by default.** Pull requests merge without review. Bugs will merge. That is expected, and they get fixed after the fact.
- **Main moves only on a green batch.** This repository merges by train (`merge = "train"` in `.twilightfactory.toml`). tf merges the open pull requests onto a `train` branch, and one pull request from `train` lands them on `main` together once its tests pass. No pull request lands on its own.
- **A failed batch splits.** A train whose tests fail doesn't land. tf splits its pull requests into two fix trains, each tested on its own. A half that passes lands; a half that fails splits again, until one pull request is left: the culprit.
- **The culprit goes back to its agent.** tf starts the culprit's pull-request agent with the failing tests from its run. Once the agent pushes a fix, the pull request rides the next train. Nobody reverts it and nobody else fixes it.
- **CI still runs on `main`, on a timer.** A green batch rarely leaves `main` failing, but a flake or a test that only fails on `main` can. When a run goes red, tf files an issue labeled `red` and starts its fixer agent on it. The fixer finds the breaking change and fixes forward. There is no rollback. A failing `main` is not an emergency: don't stop to raise the alarm, don't revert other people's work, and don't try to keep `main` green by hand.
- **A red `main` belongs to the fixer alone.** No other agent and no orchestrator files issues for it, starts agents on it, or reports it to Kevin. The fixer never waits on him: one with no fix keeps working, or files and links a blocker. STOP with a red issue open is correct: the fixer is on it. If you find `main` broken while working on something else, keep to your own change; don't fix `main` in your PR, unless you are the fixer, whose job every failure on `main` is.
- **One gate: nothing merges while `main` is red.** Trains stack up and clear once `main` is green: a run on `main` passes, or the merged fix's own run passed and nothing has merged since. The fix pull request is exempt: its own run judges it.
- **Tests are the spec.** Kevin sculpts the software through tests, not through code review. Tests check behaviour, speed and memory from the outside. Code quality matters only as far as it slows later agents down.
- **Review applies going forward.** Kevin reviews in batches, when he chooses. His feedback becomes new issues, never a block on a merged change.
- **Small and fast.** An issue should not last more than a day. One concern per issue and per pull request.
- **Releases come from green commits.** Nobody downstream sees a red `main`.

## What tf does

tf is a deterministic loop. About once a minute it reads GitHub and acts:

- builds the train from the open pull requests, and keeps one pull request from `train` into `main` with auto-merge on;
- splits a failed train into fix trains, and hands the culprit back to its agent;
- dispatches tests on `main` when they are due;
- on a red run, files the `red` issue and starts the fixer on it, which fixes forward;
- starts an agent on a pull request that conflicts or has new comments;
- cleans up worktrees of merged branches.

Run `tf` in the repo's main checkout. It opens Claude Code with tf's mod, and the mod starts the loop as a systemd user service, one per repository, that outlives the session. The mod shows the state of `main` and the open issues and pull requests in a pane. `tf run` runs the loop alone, with no screen. `tf pi` opens the older Pi screen, kept in case we go back to it.

State machines decide every one of those steps. On each tick a machine reads GitHub, git and the OS, returns one state, and tf acts on it. The machines only decide. Their READMEs are the source of truth: read them before you answer how tf behaves.

The [system machine](../../state-machines/system/README.md) (`packages/state-machines/system/README.md`) watches CI on `main`. It returns GO to dispatch a `tests.yml` run when `main` has new commits and the last run is over an hour old, and STOP while a run is in progress or nothing has changed. When the last run failed and nothing new has landed, it returns FILE_ISSUE, and tf files an issue labeled `red` and `claim`, unless a `red` issue is already open. Once a fix lands, a failed run with new commits on `main` goes back to GO, except when `main`'s head has the same tree as the last merged `run-ci` pull request and that pull request's own run passed. Then `main` counts as green without a re-run.

The [issue machine](../../state-machines/issue/README.md) (`packages/state-machines/issue/README.md`) runs one issue from `claim` to a pull request or a comment. An open issue without `claim` waits, unless auto-pickup is on. One blocked by an open issue or labeled `icebox` always waits. With `claim`, or picked up, it starts an agent in `.worktrees/issue-<N>`. When that agent has commits, CREATE_PR opens a pull request with `Fixes #N`. Under trains it gets no auto-merge: a train lands it. If the issue is labeled `red`, the pull request also gets the `run-ci` label, so the "Main is green" check judges it by its own `tests.yml` run and it can merge while `main` is failing, once that run passes in full. A fix that leaves any failure doesn't merge: the fixer stays on the same issue and pull request until its run passes. When the issue closes, the machine stops its agent and cleans up the worktree. An epic closes once its sub-issues have.

The [pull-request machine](../../state-machines/pull-request/README.md) (`packages/state-machines/pull-request/README.md`) runs one open pull request. Under trains it leaves a feeder's auto-merge off, since the train lands it; otherwise it turns auto-merge on. When the pull request has merge conflicts, or new comments since tf last pushed or commented on it, it starts an agent in the pull request's worktree, which merges `main` in, acts on the comments, and has tf push its commits. A pull request labeled `run-ci` goes through the same path. The "Main is green" check judges it by its own `tests.yml` run instead of the last run on `main`, so it can merge while `main` is failing, but only once that run passes in full. Each failed run starts an agent on it again. A pull request a split train named the culprit starts its agent the same way, with the train's failing tests in its task. Otherwise the machine waits.

The [train machine](../../state-machines/train/README.md) (`packages/state-machines/train/README.md`) runs only under `merge = "train"`. It builds `train` from `main` by merging in each open pull request that doesn't conflict, opens one pull request from `train` into `main` with auto-merge on, and dispatches `tests.yml` on it. While that run is in flight it leaves `train` alone; new pull requests wait for the next train. A train behind `main` is rebuilt and tested again. GitHub lands a green train with a merge commit. A failed one splits into two fix trains, `train-fix-<N>`, each with its own pull request into `main`; each half splits again on failure, and a fix train of one pull request names it the culprit.

The [agent machine](../../state-machines/agent/README.md) (`packages/state-machines/agent/README.md`) runs one agent in a worktree until it has delivered, and both the issue and pull-request machines enter it. It creates the worktree and a state file under `.state/`, starts a Claude Code subagent named `issue #N` or `pr #N`, and restarts it if its process dies or the target gets new comments or commits. When the agent finishes with commits, tf delivers them: CREATE_PR or a push for an issue, a push for a pull request. An issue's agent never comments: with nothing to change it commits a review file, whose pull request closes the issue. A blocked one names its blocker, and the issue gets a GitHub blocked-by link to it and stays open. One that finishes with neither starts again. A pull request's agent with no commits has its `comment.md` posted on the pull request. Agents never touch GitHub themselves.

None of that is yours to manage. Don't dispatch runs on `main`, don't merge by hand, and don't clean up other worktrees. No pull request waits on Kevin, a change to the state machine or to stored state included: it opens ready and rides the next train, and he reviews it after the merge.

## What you own

- Work in your own worktree, never in the main checkout. For issue N it is always `.worktrees/issue-<N>` on branch `issue-<N>` (`git worktree add .worktrees/issue-<N> -b issue-<N> origin/main`).
- Split independent work across subagents of your own and run them in parallel. Subagents never run tests on this box, not even single ones: they write code, lint and typecheck, and run any spec on Actions with `tf test`. You run your one red spec yourself; the box has run out of memory before.
- Write the failing test first and commit it alone, with its quoted failure under `Red:` in the commit body. Running only that test locally, once, before the fix is fine; the train's run is the green check. Run any other spec on GitHub Actions with `tf test`, which takes vitest's args, rather than locally. A fixer that splits main's failures across subagents has each of them test that way. This is a recommendation; nothing blocks a local run. Lint and typecheck locally.
- Commit; tf pushes your commits and opens the pull request ready, and a train lands it. Agents never run `gh` or `git push`. That holds for state machine and stored-state changes too: nothing waits on Kevin's approval.
- A change to an existing spec must follow the issue that asks for it. Never weaken an assertion to make a test pass.
- Never work around a decision Kevin made, and that holds for the fixer too. If a fix seems to need it, keep his design and find another fix. If none exists, flag the override at `level = 0` with one line on which decision it overrides.
- When Kevin raises a bug or request, file a GitHub issue with his words in it.
- Keep what you tell Kevin short: one thing at a time, only what he needs to act on, no status he didn't ask for, no lists of options unless he asks.

## Flags

Kevin reviews after the merge, so flag anything he might want to find later. A flag is a file, never a marker in code, a commit message or a PR body: one per flag at `.tf/review/{hash}/comment.toml`, committed with the change. `{hash}` is a short random hex name. Its fields:

- `target`: what it is about: `pr`, `commit` or `file`.
- `commit`: the commit it refers to. `line` and `column` are positions at that commit, so they stay meaningful as the file changes.
- `file`, `line`, `column`: the path and position in it, when relevant.
- `level`: the priority, below.
- `comment`: markdown. Images it links sit in the same folder, beside `comment.toml`.
- `source`: who wrote it: the implementing agent by its name, `issue #N` or `pr #N`, or a review, as `review` and the run it came from, such as `review 2026-12-07T12:00:00Z`.
- `created`: when it was written, a TOML datetime.

- `level = 0`: changes a state machine or stored state.
- `level = 1`: could break tf or lose work if wrong: auth, git history, or what gets pushed or merged.
- `level = 2`: a guess made without Kevin, or a test changed to fit an issue.
- `level = 3`: a workaround, a shortcut or a known gap.
- `level = 4`: minor, for the record.

When in doubt, pick the lower number. A flag never blocks a merge. Once reviewed, the file gains a `[reviewed]` table with `by` and `on`. `AGENTS.md` has an example and the searches that find them.

## The orchestrator

The orchestrator is the Claude Code session Kevin talks to. It does no hands-on work: every change goes through tf as an issue. With auto-pickup on, it files a plain issue and tf starts an agent on it. `claim` is only for starting one while auto-pickup is off.

- When Kevin asks for something to work, it owns the outcome until it works. It diagnoses, files issues, starts agents and unsticks tf itself. It never hands back a diagnosis, a list of causes or a step for him to run.
- An agent's report is a claim, not a fact. Before filing or relaying it, check its premise against Kevin's decisions: his issues, `AGENTS.md` and the machine READMEs. When it conflicts with one, assume the agent is wrong and restore his design.
- It reports only the result: it works, with one line on what was done. Issues filed, root causes and workarounds go in the handoff doc and the issues, for Kevin to review on his own time.
- When a path is blocked, such as a permission denial or a gate, it tries the next one. It goes to Kevin only when every path needs something only he can do, and then names that one action in one line.

`AGENTS.md` has the details.
