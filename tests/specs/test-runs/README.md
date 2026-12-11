# test-runs

Specs that keep the suite's verdict fast and trustworthy, since a train lands only on it. If one of these fails, other specs' results can't be trusted.

- CI: tests.yml, train-tests.yml, the shared setup-tests action and the scripts under .github/scripts they call. Most parse the workflow YAML and check its structure, since a real run can only happen on GitHub.
- Picking specs: `pr-tests/` holds pure units for .github/scripts/pr-tests.mjs, which picks the specs a branch's diff touches for pr-tests.yml and plans the jobs for `tf test`. `test-command*` check `tf test` itself.
- Timing and flakes: pure units for .github/scripts/median.mjs, the median test time against Kevin's 1s target, and .github/scripts/flaky.mjs, which names specs that both passed and failed at one commit.
- The test image: Node's compile cache works in the Docker image the suite runs in, and tests/docker/run.sh doesn't rebuild it when nothing changed, checked with a stand-in docker that logs its calls.
- The harness: the helpers, the terminal, `startTf` and the pinned Claude Code with a mod that other specs build on.
