# GitHub Actions runs, kept locally

tf keeps a copy of every GitHub Actions run in the repository in the checkout it runs in, one file per run under `.twilightfactory/runs/` beside the issues and pull requests, so dirsql can query them together (#2688, #2707). Each run has its workflow, branch, commit, event, status, conclusion and times, and once it ends its jobs and its failing tests with their messages. Its first start back-fills every run; later starts list only runs newer than the newest on disk. tf then updates the files from its gh watch of the runs list, and reads a run's jobs once, when it sees it ended.

These specs run `tf run` on a repo of their own against a fixture of GitHub's answers, then query the checkout through dirsql's SDK with tf's schema at `.twilightfactory/dirsql.toml`, as tf does. dirsql's CLI reads that schema link's target folder instead of the checkout, so it can't stand in.
