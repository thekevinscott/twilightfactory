# reliability

Specs that keep tf running: it starts fast, rebuilds and restarts itself after a merge, runs its loop under systemd, spends little of GitHub's rate limit, retries a stalled answer, keeps working after `/clear` or a removed worktree, and lets only one Claude Code session write. If one of these fails, tf stops or acts twice.

Most run the built CLI (`packages/twilight-factory/dist/cli.js`) in a pseudo-terminal through curtaincall, or as a child process, against a throwaway git repo from `gitRepo()`. GitHub is never reached: `tests/setup.ts` starts a proxy that answers each request from a fixture folder under `tests/fixtures/` and fails the spec on any request that bypasses `packages/gh`. Helpers such as `startTf`, `proxyRequests`, `requestLog`, `startLoop` and `cli` are globals from `tests/setup.ts`. `tf-mod-*` specs start Claude Code with the mod, as [oversight](../oversight/README.md) describes. Subfolders group one feature each.
