# pr-tests tests

Pure units for .github/scripts/pr-tests.mjs, the script behind the optional pr-tests.yml check. It reads a branch's diff against main, picks the specs to run (a subset, the full suite, or none), marks changed specs to repeat, and splits the result into jobs. The specs feed it fixed file lists, so no git or GitHub is involved.

It also plans the jobs for the specs `tf test` names: a spec under tests/budget runs with SUITE=budget in a job of its own (#2386).
