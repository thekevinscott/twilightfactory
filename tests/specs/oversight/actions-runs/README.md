# GitHub Actions runs, kept locally

tf keeps a copy of the repository's GitHub Actions runs in the checkout it runs in, one file per run under `.tf/runs/`, so dirsql can query them beside tf's other data (#2688). Each run has its workflow, branch, commit, event, status, conclusion and times, and once it ends its jobs and its failing tests with their messages. tf updates the files from its gh watch of the runs list, and reads a run's jobs once, when it ends. Failed runs that ended before tf saw them get their jobs read once at start, so past failed trains can be replayed from local data (#2913).

These specs run `tf run` on a repo of their own against a fixture of GitHub's answers, then query the checkout through dirsql's SDK with tf's schema at `.twilightfactory/dirsql.toml`, as tf does. dirsql's CLI reads that schema link's target folder instead of the checkout, so it can't stand in.
