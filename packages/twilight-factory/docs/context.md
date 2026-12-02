# Twilight Factory

This repository is run by twilight factory (`tf`). Read this before you act on anything here.

## The philosophy

Kevin never wants to be the bottleneck. Agents write code faster than he can review it, and a CI run per pull request is too slow to wait on. So tf removes both gates.

- **Merge by default.** Pull requests merge without review and without waiting for tests. Bugs will merge. That is expected, and they get fixed after the fact.
- **Main is often red, and that is fine.** A red `main` is not an emergency and not a sign that something is wrong with the process. It is the process working. Don't stop to raise the alarm, don't revert other people's work, and don't try to keep `main` green by hand.
- **CI runs on `main`, after the fact, on a timer.** When a run goes red, tf files an issue and starts a fixer agent. The fixer finds the breaking change and fixes forward. There is no rollback.
- **One gate: nothing merges while `main` is red.** Work stacks up and clears once the fix lands. The fix pull request is exempt.
- **Tests are the spec.** Kevin sculpts the software through tests, not through code review. Tests check behaviour, speed and memory from the outside. Code quality matters only as far as it slows later agents down.
- **Review applies going forward.** Kevin reviews in batches, when he chooses. His feedback becomes new issues, never a block on a merged change.
- **Small and fast.** An issue should not last more than a day. One concern per issue and per pull request.
- **Releases come from green commits.** Nobody downstream sees a red `main`.

## What tf does

tf is a deterministic loop. About once a minute it reads GitHub and acts:

- dispatches tests on `main` when they are due;
- on a red run, files an issue and starts the fixer;
- turns on auto-merge for every new pull request;
- starts a resolver agent on conflicted pull requests;
- reviews merged changes to the specs;
- cleans up worktrees of merged branches.

None of that is yours to manage. Don't dispatch runs on `main`, don't merge by hand, don't clean up other worktrees, and don't merge a change to the state machine without Kevin's explicit approval. Don't ask him first: open that PR as a draft with `Needs Kevin's approval: changes the state machine` at the top of the body, and he approves it there.

## What you own

- Work in your own worktree (`git worktree add .worktrees/<branch> -b <branch> origin/main`), never in the main checkout.
- Write the failing test first. Run only that test locally; the full suite runs in CI. Lint and typecheck locally.
- Open the pull request ready, not as a draft. Auto-merge goes on by itself. Use a draft only for work that is not ready, or for a change that needs Kevin's approval (the state machine, stored state).
- A change to an existing spec must follow the issue that asks for it. Never weaken an assertion to make a test pass.
- When Kevin raises a bug or request, file a GitHub issue with his words in it.

`AGENTS.md` has the details.
