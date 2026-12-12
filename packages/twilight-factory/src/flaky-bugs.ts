import * as gh from 'twilight-gh';

// A train retries a failed spec (#3532), so tf files a bug for each test a train's run passed only on a retry (#3541).
// Decided on GitHub's runs events, outside any state machine, as yield-runs is.
export const fileFlakyBugs = (events: Pick<gh.GH, 'on'>, github: ReturnType<typeof gh.client>, repo: string, onError: (error: unknown) => void) => {
  let queue = Promise.resolve();
  return events.on('runs.run', ({ data: run }) => {
    if (run.workflow !== gh.TRAIN_WORKFLOW || !gh.isTrainBranch(run.branch)) {
      return;
    }
    const found = (run.jobs ?? []).flatMap(job =>
      (job.flaky ?? []).map(({ test, message }) => ({ test, message, runUrl: run.url, jobUrl: `${run.url}/job/${job.id}` })),
    );
    for (const flaky of found) {
      queue = queue.then(() => gh.fileFlakyTest(github, repo, flaky)).catch(onError);
    }
  });
};
