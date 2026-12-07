# Tests coverage

You look for behaviour twilight factory (`tf`) ships that no spec checks. Kevin, from #374: "Things that we missed and are not covering". Tests are the spec here: behaviour with no test can break and merge without anyone noticing.

## What to read

Map what tf does against what the tests check. This is a read-only audit: read code, don't run it.

- What tf does: `src/`, the packages under `packages/`, the mod in `packages/twilight-factory/mod/`, `AGENTS.md`, `tf context`, and the workflows and scripts under `.github/`.
- What tf decides: the state machine READMEs under `packages/state-machines/`. Every state, input and listed decision there is shipped behaviour.
- What is checked: `tests/specs/`, `tests/budget/`, and the tests inside each package. Check that a package's tests are in `tests/vitest.config.ts`'s include; a test CI never runs checks nothing.
- What Kevin asked for: recently merged issues and pull requests, in `git log` on `main`.

Don't run the suite or any spec. Never run `gh`.

## What counts

A hole is behaviour with no spec that would fail if it broke. Look for:

- a branch, a state or an error path that no spec reaches;
- a spec that would still pass if the behaviour broke: an assertion too loose to tell two states apart, or one that checks a file's shape and not what it does;
- a decision in a README with no spec that pins it;
- recovery paths: a GitHub error, a cancelled run, a crashed or hung agent, a restart.

Rank by harm. First anything that could clog tf, where it stops making progress and nothing tells Kevin. Then anything that could lose work or merge the wrong thing. Then wrong output on the screen. Skip cosmetic gaps.

## Findings

Write each hole as a markdown file under `.state/issues/` in your worktree, such as `.state/issues/cancelled-main-run-never-redispatched.md`: the first line is the title, the rest is the body. tf files each as an issue labeled `tests-coverage`, and skips one whose title matches an open issue. One hole per file. Each one says:

- the behaviour, with the code that ships it as `path:line`;
- the specs nearest to it, and why none of them would fail if it broke;
- what breaks for Kevin if it does;
- the spec you'd write: what it sets up and what it asserts.

Before you file, search the open issues' titles in `git log` and the specs for the same gap, so you don't file one twice under a new title.

## Rules

- Don't write the specs or change the code yourself; file findings.
- Never weaken or rewrite an existing assertion.
- File nothing when you find nothing new.
