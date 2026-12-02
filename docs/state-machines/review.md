# Review

Tracks how much of `main` Kevin has not reviewed yet, and shows the diff to review. Reads git and the `reviews/` directory only. Code: `packages/twilight-factory/src/reviews.ts` (`lastReviewedCommit`), `review-bar.ts`, `review-view.ts` (`openReview`); wiring in `core.ts` (`showReview`, `pullRipCord`) and `extension.ts` (the `/review` command).

## Inputs

| Input | Read from |
| --- | --- |
| last reviewed commit | the newest in history of the `commit:` frontmatter values in `reviews/*.md`, queried with dirsql (`git rev-list --topo-order -n1`) |
| origin/main | `refs/remotes/origin/main` |
| unreviewed lines | insertions plus deletions from the last reviewed commit to origin/main, excluding `reviews/` (`git diff --shortstat`) |
| `max` | `TF_REVIEW_MAX_LOC`, else `review_chunk_size` in `.twilightfactory.toml` (default 1000) |
| `chunks` | `TF_REVIEW_CHUNKS`, else 4 |

## Review bar

Read each refresh; shown in the status row.

- No review record: 0 lines.
- Lines below `max`: `review ▰▱▱▱ <lines>/<max>`, warning color.
- Lines at or above `max`: the same with `full`, error color, and tf calls `pullRipCord`, which does nothing yet: what a full bar does is undecided (#178), and stopping merges or runs would change the main machine.
- git fails: `review: <error>`, shown as full.

## Review view

Opened with Enter on the review cell or `/review`.

- No record: "No review yet".
- Last reviewed commit equals origin/main: "Nothing to review".
- Otherwise: the diff from the last reviewed commit to origin/main.

tf never writes a review record. Kevin adds one under `reviews/` to move the start.
