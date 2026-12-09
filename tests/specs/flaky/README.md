# flaky tests

Pure units for .github/scripts/flaky.mjs, which reads the vitest JSON reports of several runs at one commit and names the specs that both passed and failed. The tests-flaky agent reads its output; that agent's own specs are in tests-flaky.
