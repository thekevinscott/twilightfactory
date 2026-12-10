# Twilight Factory

This repository is run by twilight factory (`tf`). Read this before you act on anything here.

## The philosophy

Kevin never wants to be the bottleneck. Agents write code faster than he can review it, and a CI run per pull request is too slow to wait on. So tf removes review and tests pull requests in batches.

- **Merge by default.** Pull requests merge without review. Bugs will merge. That is expected, and they get fixed after the fact.
- **Main moves only on a green batch.** This repository merges by train (`merge = "train"` in `.twilightfactory.toml`). tf merges the open pull requests onto a `train` branch, and one pull request from `train` lands them on `main` together once its tests pass. No pull request lands on its own.
- **A failed batch splits.** A train whose tests fail doesn't land. tf splits its pull requests into two fix trains, each tested on its own. A half that passes lands; a half that fails splits again, until one pull request is left: the culprit.
- **The culprit goes back to its agent.** tf starts the culprit's pull-request agent with the failing tests from its run. Once the agent pushes a fix, the pull request rides the next train. Nobody reverts it and nobody else fixes it.
- **Main is tested one run at a time.** Only a green train moves `main`, and tf still tests it: one run at a time, with `main`'s newest head next once the current run ends, so every commit on `main` has been or is being checked (#2463). There is no rollback. A failing `main` is not an emergency: don't stop to raise the alarm, don't revert other people's work, and don't try to keep `main` green by hand.
- **Keep to your own change.** No agent and no orchestrator files issues for a failing `main`, starts agents on it, or reports it to Kevin; tf files its fixer itself (#2464). If you find `main` broken while working on something else, don't fix `main` in your PR.
- **One gate: the train's tests.** Nothing lands on `main` except a train whose tests passed.
- **Tests are the spec.** Kevin sculpts the software through tests, not through code review. Tests check behaviour, speed and memory from the outside. Behaviour with no integration spec may be removed later. Specs are black box and go through public APIs only: the `tf` CLI, the mod and its pane, the review site and its `/api`, and tf's effects on GitHub and git. No spec imports a package's internals. Specs say nothing about how the code is built, so a unit test whose behaviour can't be seen from outside gets no spec (#2367). Code quality matters only as far as it slows later agents down.
- **Review applies going forward.** Kevin reviews in batches, when he chooses. His feedback becomes new issues, never a block on a merged change.
- **Small and fast.** An issue should not last more than a day. One concern per issue and per pull request.
- **Releases come from green commits.** Nobody downstream sees a red `main`.

## What tf does

tf is a deterministic loop. About once a minute it reads GitHub and acts:

- builds the train from the open pull requests, and keeps one pull request from `train` into `main` with auto-merge on;
- splits a failed train into fix trains, and hands the culprit back to its agent;
- starts an agent on a pull request that conflicts or has new comments;
- cleans up worktrees of merged branches.

Run `tf` in the repo's main checkout. It opens Claude Code with tf's mod, and the mod starts the loop as a systemd user service, one per repository, that outlives the session. The mod shows the state of `main` and the open issues and pull requests in a pane. `tf run` runs the loop alone, with no screen. `tf pi` opens the older Pi screen, kept in case we go back to it.

State machines decide every one of those steps. On each tick a machine reads GitHub, git and the OS, returns one state, and tf acts on it. The machines only decide. Their READMEs are the source of truth: read them before you answer how tf behaves.

The [system machine](../../state-machines/system/README.md) (`packages/state-machines/system/README.md`) watches CI on `main`, with or without trains (#2463). It returns GO to dispatch a `tests.yml` run when `main`'s head has no run yet, and STOP while a run is in progress or the head was already tested, so `main` has one tests run at a time and its newest head goes next. When the newest completed run failed, it returns FIX: tf files a `red` issue with `claim` for that run's commit, and the issue's agent fixes it from that commit. Fixers go one at a time: the next starts once the open one's fix lands (#2464).

The [issue machine](../../state-machines/issue/README.md) (`packages/state-machines/issue/README.md`) runs one issue from `claim` to a pull request or a comment. An open issue without `claim` waits, unless auto-pickup is on. One blocked by an open issue or labeled `icebox` always waits. With `claim`, or picked up, it starts an agent in `.worktrees/issue-<N>`. When that agent has commits, CREATE_PR opens a pull request with `Fixes #N`. Under trains it gets no auto-merge: a train lands it. When the issue closes, the machine stops its agent and cleans up the worktree. An epic closes once its sub-issues have.

The [pull-request machine](../../state-machines/pull-request/README.md) (`packages/state-machines/pull-request/README.md`) runs one open pull request. Under trains it leaves a feeder's auto-merge off, since the train lands it; otherwise it turns auto-merge on. When the pull request has merge conflicts, or new comments since tf last pushed or commented on it, it starts an agent in the pull request's worktree, which merges `main` in, acts on the comments, and has tf push its commits. A pull request a split train named the culprit starts its agent the same way, with the train's failing tests in its task. Otherwise the machine waits.

The [train machine](../../state-machines/train/README.md) (`packages/state-machines/train/README.md`) runs only under `merge = "train"`. It builds `train` from `main` by merging in each open pull request that doesn't conflict, opens one pull request from `train` into `main` with auto-merge on, and that pull request runs "Train tests", the train's one test run. While that run is in flight it leaves `train` alone; new pull requests wait for the next train, until one has waited 30 minutes, when they start another train from `main` together (#2217, #2618). A train behind `main` is rebuilt and tested again. GitHub lands a green train with a merge commit. A failed one splits into two fix trains, `split-<its PR>-a` and `-b`, each with its own pull request into `main`; each half splits again on failure, and a fix train of one pull request names it the culprit.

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

- `level = 0`: changes a state machine or stored state, or adds or changes a package in a `package.json`'s dependencies.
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
