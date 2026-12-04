# Twilight Factory

This repository is run by twilight factory (`tf`). Read this before you act on anything here.

## The philosophy

Kevin never wants to be the bottleneck. Agents write code faster than he can review it, and a CI run per pull request is too slow to wait on. So tf removes both gates.

- **Merge by default.** Pull requests merge without review and without waiting for tests. Bugs will merge. That is expected, and they get fixed after the fact.
- **Main is often red, and that is fine.** A red `main` is not an emergency and not a sign that something is wrong with the process. It is the process working. Don't stop to raise the alarm, don't revert other people's work, and don't try to keep `main` green by hand.
- **CI runs on `main`, after the fact, on a timer.** When a run goes red, tf files an issue labeled `red` and starts its fixer agent on it. The fixer finds the breaking change and fixes forward. There is no rollback.
- **A red `main` belongs to the fixer alone.** No other agent and no orchestrator files issues for it, starts agents on it, or reports it to Kevin, unless the fixer asks for him (phase `question`). STOP with a red issue open is correct: the fixer is on it. If you find `main` broken while working on something else, keep to your own change; don't fix `main` in your PR.
- **One gate: nothing merges while `main` is red.** Work stacks up and clears once the fix lands. The fix pull request is exempt.
- **Tests are the spec.** Kevin sculpts the software through tests, not through code review. Tests check behaviour, speed and memory from the outside. Code quality matters only as far as it slows later agents down.
- **Review applies going forward.** Kevin reviews in batches, when he chooses. His feedback becomes new issues, never a block on a merged change.
- **Small and fast.** An issue should not last more than a day. One concern per issue and per pull request.
- **Releases come from green commits.** Nobody downstream sees a red `main`.

## What tf does

tf is a deterministic loop. About once a minute it reads GitHub and acts:

- dispatches tests on `main` when they are due;
- on a red run, files the `red` issue and starts the fixer on it, which fixes forward;
- turns on auto-merge for every new pull request;
- starts an agent on a pull request that conflicts or has new comments;
- cleans up worktrees of merged branches.

Run `tf` in the repo's main checkout. It opens Claude Code with tf's mod, and the mod starts the loop as a systemd user service, one per repository, that outlives the session. The mod shows the state of `main` and the open issues and pull requests in a pane. `tf run` runs the loop alone, with no screen. `tf pi` opens the older Pi screen, kept in case we go back to it.

The state machines decide every one of those steps. Their READMEs are the source of truth. Before you answer how tf behaves, read all four:

- `packages/state-machines/system/README.md`: CI on `main`; files an issue when a run fails.
- `packages/state-machines/issue/README.md`: one issue, from `claim` to PR or comment.
- `packages/state-machines/pull-request/README.md`: one PR: auto-merge, conflicts, new comments.
- `packages/state-machines/agent/README.md`: one agent in a worktree; issue and pull-request enter it.

## A failing main, end to end

1. A `tests.yml` run on `main` fails.
2. The system machine returns FILE_ISSUE. tf files an issue labeled `red` and `claim`.
3. The issue machine sees `claim` and starts the fixer agent in `.worktrees/issue-<N>`. It finds the breaking change and fixes forward.
4. The agent delivers, and CREATE_PR opens the PR. Because the issue is `red`, the PR also gets the `run-ci` label.
5. `run-ci` exempts the PR from the gate: the "Main is green" check judges it by its own `tests.yml` run, not by the run on `main`.
6. The PR merges while `main` is still failing, and closes the issue.
7. `fixPassed`: `main`'s head now has the same tree as the merged `run-ci` PR, whose own run passed. The system machine counts `main` as green without re-running it, and "Main is green" passes again for the work that stacked up.

None of that is yours to manage. Don't dispatch runs on `main`, don't merge by hand, don't clean up other worktrees, and don't merge a change to the state machine without Kevin's explicit approval. Don't ask him first: open that PR as a draft with `Needs Kevin's approval: changes the state machine` at the top of the body, and he approves it there.

## What you own

- Work in your own worktree, never in the main checkout. For issue N it is always `.worktrees/issue-<N>` on branch `issue-<N>` (`git worktree add .worktrees/issue-<N> -b issue-<N> origin/main`).
- Write the failing test first. Run only that test locally; the full suite runs in CI. Lint and typecheck locally.
- Open the pull request ready, not as a draft. Auto-merge goes on by itself. Use a draft only for work that is not ready, or for a change that needs Kevin's approval (the state machine, stored state).
- A change to an existing spec must follow the issue that asks for it. Never weaken an assertion to make a test pass.
- When Kevin raises a bug or request, file a GitHub issue with his words in it.
- Keep what you tell Kevin short: one thing at a time, only what he needs to act on, no status he didn't ask for, no lists of options unless he asks.

`AGENTS.md` has the details.
