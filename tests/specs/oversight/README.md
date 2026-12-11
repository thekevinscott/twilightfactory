# oversight

Specs for how Kevin sees and steers tf: the mod's pane and its keys, the issue view, the status row, the review site, `tf state` and the commands he runs by hand. If one of these fails, Kevin can't tell what tf is doing or can't act on it.

`tf-mod-*` specs start the real Claude Code binary, pinned in package.json, with tf's mod (`packages/twilight-factory/mod`) loaded, and drive it through a terminal with curtaincall. `tests/claude-code.ts` sets it up: a config folder with login and trust already answered, a proxy that answers every request from a recorded fixture under `tests/fixtures/` and logs it, a throwaway git repo, and stub `systemd-run`, `systemctl` and `journalctl` so nothing reaches the real loop or GitHub. Specs feed the loop's journal by hand to make the mod refresh, read the stub systemd log to check how the loop was started, and read the proxy's log to check what was sent to GitHub or the model. The focus ring draws in reverse video, so many specs find the selected row by reading cell styles.

The rest run the `tf` CLI or its loop, as [reliability](../reliability/README.md) describes. `review/` drives the review site in a browser, `pr-pane/` the Pi screen's pane, and `state/` what `tf state` prints.
