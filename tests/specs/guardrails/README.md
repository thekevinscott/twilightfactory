# guardrails

Specs that keep agents, and anyone else, from skipping a check or going around tf. If one of these fails, an agent could land work that nobody checked.

- Signed pushes: the pre-push hook that refuses unsigned commits before they reach GitHub, its installer, and the Claude Code guard that asks Kevin before an edit to the check script. Each spec builds a throwaway clone with a bare remote and runs the real hook scripts against it, with the user's git config turned off.
- Lint: Biome runs in the pre-commit hook on every commit, merge commits included, since CI runs no lint. The github-calls specs lint a probe file at a real path and check that raw GitHub calls outside packages/gh are refused. `public-api-only` fails when a spec imports from `packages/` or a workspace package, so every spec drives tf from outside (#2370). `no-fixed-waits` fails on a fixed wait anywhere under `tests/`, outside the few windows and graces it lists, so every wait ends on its event (#3658).
- GitHub through gh: `requests-through-gh` is the test proxy's check that no request reaches GitHub around packages/gh, and `user-commands-through-gh` holds tf's own commands to it. The specs for packages/gh itself live in [packages/gh/tests](../../../packages/gh/tests/README.md).
- Agents act as the bot: the mod's agents sign commits with the bot's key, and the main session tf runs in never pushes.
- The worker guards: `tf-worker-*` check the Bash hook of the tf-worker agent type, and `tf-mod-worker-*` the mod's guard. Both refuse `gh` and `git push` where they run, a reset over pushed or unpushed work, a spec commit without `Red:`, and `--no-verify`, so tf owns every GitHub write. `tf-mod-*` specs start Claude Code with the mod, as [oversight](../oversight/README.md) describes.
