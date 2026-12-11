# Trains, from outside

These specs start tf with `merge = "train"` through `startTf`, or its loop under a stand-in for the mod, and watch trains only from outside (#2376): what tf pushes to the repo's origin, what it sends GitHub and which agents it starts. The repo comes from `originRepo()` in `tests/origin-repo.ts`, whose origin is a local bare repo, so tf's pushes of `train` and its other trains (`train-<N>`, `split-<PR>-a`, `fork-<N>`, `culprit-<N>`, #2580) land somewhere a spec can read. `train-harness.ts` builds that repo, trains pushed as tf pushes them, and a fixture folder of GitHub's answers for the heads each spec makes.

`trains.test.ts` covers a train built with its pull request into main, a failed train split into fix trains, and a lone pull request of a failed train held as the culprit. The other files cover each way a train can go wrong that the train machine's README names (#2379): a culprit sent to its agent and flaky halves, cancelled runs, full runners and empty trains, main moving mid-run, conflicting or moving feeders, and failed builds, trains deleted by hand, GitHub errors and a restart.

`train-split.test.ts` follows a failed batch down to its culprit (#2401): a failed train of four splits into its lower and upper halves, each fix train's pull request body lists its members, a failed fix train of two splits into one fix train per pull request, and a failed fix train of one names its pull request the culprit and starts its agent with the failed run. Its repo, fix-train and fixture helpers live in `train-repos.ts`.

`main-runs.test.ts` covers tests on main under trains (#2463): tf runs one at a time, and once the run in flight ends it tests main's newest head.

`keeps-conflicting.test.ts` covers a pull request that keeps conflicting with main (#2844): once it has merged main in and conflicts again, a newer pull request that would conflict with it stays off the train until it lands.
