# Train

With `merge = "train"` in `.twilightfactory.toml`, tf collects the open pull requests onto a `train` branch, and one pull request from `train` lands them on main once its CI passes (#1799, part of the train epic). tf runs this machine only in that mode.

Inputs:

- the open pull requests into main other than the train PR, the feeders: each one's head, whether that head is in main, whether GitHub says it conflicts with main or it waits for an older pull request that keeps conflicting (#2844), and how long ago its head was committed (GitHub, git)
- the open pull request from `train` into main, or none (GitHub)
- that pull request's required check on `train`'s head: pending, success, failure or cancelled (GitHub)
- whether GitHub says the train PR conflicts with main (GitHub), and its riders: the feeder heads merged into `train` since main (git)
- whether the train PR has auto-merge on (GitHub)
- the feeder heads the last build left out, from the train PR's body (GitHub)
- whether the runners are full: a train's run, regular or fix, waits for a runner, or tf already started one this tick (GitHub)
- whether Kevin asked for the next train now, with "Start a train now" on the review site's system tab (#2732)

A feeder whose head is in `train` but not in main is riding. One whose head is in main is merged. A feeder's GitHub `mergeCommit` is its merge commit on `train`, never a commit on main, so the machine doesn't read it.

```mermaid
flowchart TD
    T[Tick] --> P{Train PR open?}
    P -- no --> C{A feeder not on main<br/>and not conflicting?}
    C -- yes --> B[BUILD]
    C -- no --> W[WAIT]
    P -- yes --> R{Its CI<br/>in flight?}
    R -- yes --> N{A PR off it waiting<br/>over 30 minutes?}
    N -- yes --> X[NEXT]
    N -- no --> W
    R -- no --> BH{Train conflicts with main,<br/>or its CI cancelled?}
    BH -- yes --> B
    BH -- no --> AM{Auto-merge on?}
    AM -- no --> A[AUTO_MERGE]
    AM -- yes --> OK{CI passed?}
    OK -- yes --> W
    OK -- no --> S{Every rider closed, moved<br/>or split off, or no riders and<br/>a new feeder not left out last time?}
    S -- yes --> B
    S -- no --> W
```

A BUILD or NEXT while the runners are full is a WAIT instead (#2330). The diagram leaves that check out so each branch stays readable.

When Kevin asked for the next train now (#2732), any pull request waiting off a train in flight counts as having waited 30 minutes, and so does one waiting off a train that passed and is about to land: either gives NEXT. The diagram leaves that out too.

Actions:

- **BUILD**: checks out `train` from `origin/main` and merges each candidate feeder's current head into it with `--no-ff`, never squash or rebase. A head that doesn't merge cleanly is aborted and left out. It force-pushes `train`, then opens the train PR into main with auto-merge on (merge commit), or updates the open one. A failed train rebuilt with the next batch is a batch of its own: when that build merges a feeder, it closes the failed train PR first and opens a new one, so the failed batch's splits are named after it, never after the batch that rides next (#3510). A cancelled or conflicting train, or one a fork rebuilds, is the same batch tested again and keeps its PR. The PR body lists the riders and the left-out heads. A build that merges nothing and leaves nothing out closes the open train PR instead, so an empty train never sits open with nothing to test and the next candidate opens a new one (#2065). The push runs "Train tests" (`train-tests.yml`) on the train PR; tf dispatches no run of its own, so each train head is tested once, by the run the required check reads (#1978).
- **AUTO_MERGE**: turns auto-merge on for the train PR, merge commit.
- **NEXT**: once one of the pull requests waiting behind the train in flight has waited over 30 minutes, or Kevin asked for the next train now, starts another train for all of them: candidate feeders not riding it. It builds them on main as a fix train, `train-2`, or the lowest free number from 2, titled "Train 2",, and opens its pull request into main with auto-merge on (#2217). From then on they are that train's, as a fix train's members are: it is rebuilt when it conflicts with main, splits on failure and names a lone culprit, and the regular train leaves them out until it lands or they leave it.
- **WAIT**: nothing. Also what BUILD and NEXT become while the runners are full. GitHub lands a passed train PR on its own; tf never moves main.

Before the machine runs, each tick makes main's ruleset require the "Train tests" check, not up to date with main, and allow merge commits, so no pull request lands on main beside the train (#1877). It reads the rulesets from tf's copy, which tf polls from GitHub, and the first tick waits for that copy; a tick with no copy yet skips this step (#3398). A ruleset already set up that way is left alone. A failure is shown in tf's pane and the tick goes on.

A tick that hasn't finished after five minutes (`TF_TRAIN_TICK_MS`), such as one waiting on a GitHub call that never answers, shows `tf: train: tick did not finish` in tf's pane, and the next tick runs (#2383).

When the machine waits on a failed train, tf asks the fix-train decision (`packages/twilight-factory/src/fix-train.ts`) about its riders (#1856). With more than one, it splits them into two fix trains named after the failed train's pull request, `split-<PR>-a` and `-b`, titled "Split of #<PR>, half a", each with its own pull request into main. Each half is built on the main commit the failed train was built on, not on main as it is now, so it tests a subset of exactly what failed (#3535). A half that splits again adds a letter: `split-<PR>-aa` and `-ab`, and its own branch is deleted. A train pull request that fails again while an earlier split of it is still open numbers the new split, `split-<PR>-2-a` and `-b`, titled "Split 2 of #<PR>, half a", so the open halves keep their members (#2722). Their riders count as suspects and leave the train, so the next tick rebuilds it without them. With one rider, that pull request is the culprit: the [pull-request machine](../pull-request/README.md) sends it back to its agent with the failed run, and tf holds it on `culprit-<N>` at the head that failed, with no pull request, so the next tick rebuilds the train without it and nothing tests that head again (#1961). Each tick also rebuilds a fix train that conflicts with main once its run has ended, so a run in progress is never cancelled (#2320, #2462), under its own branch and pull request even once its lowest member has left (#2230); one merely behind main lands as it is once its run passes, splits a failed one with more than one member (both only while the runners have room, #2330), and deletes one whose members all left, as a culprit's push does, so they ride again. A train counts the pull requests it was built with: one that failed with several aboard names no culprit even once all but one have pushed or closed, but splits off the one left so it is tested alone first (#3279). A failed fix train of one member names it the culprit even once main has moved, and is rebuilt on the newer main only after its agent answers the failed run with a comment, so main moving right after the failure retries nothing (#2231). A rebuild leaves out a member that conflicts with the new main. A pull request that merges onto neither an open fix train nor main stays off the regular train, so a member left out that way waits until its agent pushes a head that merges (#2234). One that merges onto main but not onto a second regular train, left out for conflicting with another of its pull requests, was never on a failed train and rides the regular train (#2721). One a split, fork or culprit branch left out stays off the regular train whatever main says: it was on the failed train and has no verdict yet (#2731). A fix train's pull request body lists the pull requests its build merged, and each rebuild rewrites it (#2721). tf reads that from git each tick and writes no record of it on the fix train (#2270). A held culprit's branch is never rebuilt or tested; its agent's push deletes it, and so does main gaining a commit, so a culprit whose agent found nothing to change rides the next train on the newer main (#1992).

"Start a train now", at the top left of the review site's system tab, asks for the next train now (#2732). The click goes through the review site's `/api` to tf's loop, which keeps the ask in `.twilightfactory/train-now` in its checkout and runs a tick. The machine then starts the train NEXT would start after 30 minutes. While the runners are full the ask waits, and the button says so; the train starts once they have room. A tick drops the ask once a train took it, or when there is nothing for it to start. The button is disabled, with one line why, when no pull request waits for a train.

`tf fork <N>` forks a train for one pull request, outside the machine (#2447). It starts a fix train, `fork-<N>`, titled "Fork of #<N>", built on main with only N, and opens its pull request into main with auto-merge on. From then on it is a fix train like any other: rebuilt when it conflicts with main, it names N the culprit when it fails and lands N when it passes. N counts as a suspect, so the regular train leaves it out. When N rides the regular train, that train is rebuilt on main without it, even while its run is in flight, so a train that keeps failing whole no longer holds N back.

The fixer's pull request, the one from the branch of an open `red` issue, never rides the regular train or waits behind it (#2465). Each tick, before any other train work, tf forks it as `tf fork` would: a fix train `fork-<N>` built on main with only that pull request, whose pull request into main has auto-merge on. It is tested alone and lands as soon as its run passes. From then on it is a fix train like any other: it names the fixer's pull request the culprit when it fails, and once its agent pushes, the next tick forks it again. A fixer's pull request that conflicts with main waits for its agent, and one already riding a train in flight stays on it.

While main fails, tf stops spending runners on trains built on the failing main (#3542). It knows main fails from an open `red` issue, whose body names the commit main's run failed on. Each tick, it cancels the run of every train, split and fix train whose branch holds that commit, other than the fixer's fork, and deletes such a split, so its pull requests go back to the regular train. Until the fixer's change lands and closes the `red` issue, it starts no train run but the fixer's fork: no build, rebuild, split or next train, as if the runners were full. A train built before main broke runs on and lands as usual (#2462). Once the `red` issue closes, the cancelled trains are rebuilt on the fixed main, as any cancelled train is (#2232). A tests run that passed on a later main lifts the hold the same way, though the `red` issue is still open: main no longer fails, and the fixer rides its own fork until it lands (#3650).

Decisions (the train epic and #1799):

- Merge each feeder's head into `train` with `--no-ff`; never squash or rebase.
- The train PR runs from `train` into main, with auto-merge on and a merge commit. GitHub lands it when the required check passes.
- While the train PR's CI is in flight, `train` is not touched. New pull requests and new commits wait for the next train.
- (#2217, #2618) Unless one has waited long: once a candidate feeder behind a train in flight has waited over 30 minutes since its head was committed, the waiting ones start another train together. How many wait doesn't count: a count of 3 kept starting small trains side by side, each on a runner of its own (#2618). It is built on main, not on `train`, so it lands on its own whether or not `train` does. (Claude, #2217) 30 minutes was picked without measuring a train run; #2596 tunes it.
- (#2330) tf starts no more train runs than the runners can take, whatever their limit in the repository. A train run that waits for a runner means they are full: until it gets one, no train is built, rebuilt, split or started, so the runs in flight finish instead of queueing. A run tf started this tick has no runner yet either, so a tick starts at most one build, rebuild or split. Fix trains come before the regular train in a tick. Naming a culprit and holding it start no run, so they go on. (Claude, #2330) A run counts as waiting while GitHub shows it queued, before any of its jobs starts; one with some jobs running and others queued counts as moving, so tf can overshoot by one run.
- (#2732) Kevin can start the next train at once from the system tab, without the 30 minutes. The click only asks; the machine still starts the train, and the runners' room still holds it back. (Claude, #2732) The ask is kept in a file in the checkout so a restart doesn't drop it, and a failed train in flight ignores it: its riders split first.
- (#2447) Kevin can fork one pull request off the trains with `tf fork <N>`. The regular train it rode is rebuilt without it at once, though its run is in flight: the fork exists to free a pull request from a train that is stuck.
- (#2465) The fixer's pull request bypasses the train by definition: tf tests it on its own and lands it when its tests pass. (Claude, #2465) It still waits for a free runner (#2330), but takes the first one, ahead of fix trains and the regular train. It reuses the `fork-<N>` branch rather than a name of its own.
- After the train PR merges, the next tick has no train PR and builds the next train from main.
- (#3510) Each batch gets its own train PR: rebuilding a failed train with the next batch closes the failed train PR and opens a new one, so splits are named after the batch that failed. (Claude, #3510) A cancelled, conflicting or forked train's rebuild keeps its PR: it is the same batch tested again, and the fork spec (#2447) expects no new train PR. (Claude, #3510) The branch stays `train`: tf knows a train's kind by its branch name, and the splits take their names from the pull request.
- (#2462) A train or fix train is built once, tested once, and lands when its tests pass, even if main has moved since. tf rebuilds it on main only when GitHub says it conflicts with main. Main's ruleset doesn't require branches up to date, and tf keeps it that way. This replaces "a train PR behind main is rebuilt from main" and the fix-train rebuilds on main moving (#2320). (Claude, #2462) A failed lone culprit is still retried on the newer main once its agent answered (#2231), and a held culprit still rides again once main gains a commit (#1992): those retry a failed head, they don't rebuild a green one.
- (#1978) One test run per train head: the "Train tests" run on its pull request, which is the run tf reads.
- Everything is derived from git and GitHub; nothing is stored.
- (#3535) A split is built on its failed train's base, the main commit that train was built on, so main moving or breaking during the halving can't make every half fail and name an innocent culprit. A half that passes lands as it is, behind main, as #2462 allows; it is rebuilt on main only when GitHub says it conflicts. (Claude, #3535) tf finds the base in git, as the first parent of the train's oldest merge that main lacks, and falls back to main when it finds none.
- (#2580) Each train's branch says what it is: `train`, `train-<N>` for another regular train, `split-<PR>-<a|b...>` for a failed train's halves, or `split-<PR>-<N>-<a|b...>` for its Nth split while an earlier one is open (#2722), `fork-<N>` and `culprit-<N>`. Its pull request's title says the same in words. tf knows a branch is a train by its name. An open `train-fix-<N>` from before finishes under that name.
- (#2320) A fix train whose run is in progress is not rebuilt, even when it conflicts with main. Its run finishes first.
- (#3542) While main fails, the run of every train built on the failing main is cancelled at once, on the first failure, and nothing builds a new train or split until the fixer's change lands. A split built on the failing main is dropped, and its pull requests ride one train again. The fixer's fork is never cancelled, and a train built before main broke runs on. (Claude, #3542) Main counts as failing while a `red` issue names the failed commit in its body, as tf files it; one that names none holds no train back. Only splits are dropped: a next train or fork built on the failing main is cancelled and rebuilt once the fix lands.
- (#3650) A tests run that passed on main at a commit after the failed one lifts the hold, even while the `red` issue's fixer is open. (Claude, #3650) Read from tf's copy of the runs; until it holds that run, the hold stays.
- (#2232) A cancelled "Train tests" run counts as neither passed nor failed. The train is rebuilt so it runs again, and nothing splits; a fix train on the current main is rebuilt the same way.
- (Claude, #1799) A failed train is rebuilt only when it would change: its riders closed or got new commits, or a feeder came that the last build didn't leave out. Otherwise it waits, so a broken train is not rebuilt every tick.
- (#1975) A failed train with several riders is not rebuilt when one of them pushes or closes. The others still split, and the one that moved leaves its half, as a culprit's push leaves its fix train (#1805). It is rebuilt once every rider has left. (#3135) Riders are counted as the train was built, so one rider left after the others moved is not the culprit: it splits onto a fix train of its own, and only that one's failure names it.
- (#1954) A failed train with riders is not rebuilt for new feeders. It splits, or names its one rider the culprit, first; its riders leave as fix trains take them, and only then is it rebuilt with the new feeders. A new feeder rebuilds a failed train only when it has no riders.
- (#1961) A failed head holds back only itself. A lone culprit is held off `train` on a fix-train branch at the failed head, so the waiting pull requests ride the next train without it. The hold opens no pull request and runs no tests: a failed run is never retried. It rides again once its agent pushes, or once main gains a commit: that train tests it on a newer main, not the head that failed (#1992).
- (#2844) A pull request that keeps conflicting with main still lands. Once its agent has merged main in and GitHub says it conflicts again, newer pull requests whose own changes would conflict with its head count as conflicting too, so no train takes them before it. Only the oldest such pull request holds others back, and only while its head is under a day old, so an abandoned one can't clog the trains. (Claude, #2844) A day was picked without measuring; it matches "an issue should not last more than a day".
- (Claude, #1799) A feeder GitHub marks as conflicting with main is not a candidate. Its own pull-request agent resolves the conflict first. With no candidates there is nothing to open a train PR with, so the machine waits.

## Package

`twilight-train-machine`, built on [`twilight-state-machine`](../state-machine/README.md). It only decides; tf acts on the state.

```typescript
import { type TrainState, trainMachine, trainState } from 'twilight-train-machine';

trainState({ feeders, train, runnersFull, asked }); // 'BUILD' | 'AUTO_MERGE' | 'NEXT' | 'WAIT'
trainMachine({ feeders, train }); // the same over async iterables
```

- `feeders`: the open pull requests into main other than the train PR, each `{ head, merged, conflicting, waited }`, `waited` in milliseconds since its head was committed.
- `train`: the open train PR as `{ ci, conflicting, autoMerge, riders, leftOut }`, or `null` when none is open.
- `runnersFull`: optional, `true` while a train run waits for a runner or tf started one this tick.
- `asked`: optional, `true` while Kevin's ask for the next train now waits (#2732).
