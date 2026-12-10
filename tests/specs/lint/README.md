# lint tests

Specs for the lint setup. The pre-commit hook runs Biome on staged files, so CI runs no lint. The github-calls specs lint a probe file at a real path in the repo and check that raw GitHub calls outside packages/gh are refused. The public-api-only spec fails when a spec under `tests/specs/` imports from `packages/` or a workspace package, so every spec drives tf from outside (#2370).
