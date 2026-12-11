import type { Watcher } from './events.js';
import { finishedTrainRunsWatcher } from './finished-train-runs-watcher.js';
import { issueWatcher } from './issue-watchers.js';
import { mainWatcher } from './main-watcher.js';
import { runsWatcher } from './runs-watcher.js';
import { pullRequestHeadWatcher } from './pull-request-head-watchers.js';
import { pullRequestRecordWatcher } from './pull-request-records.js';
import { activityWatcher, conflictWatcher, pullRequestWatcher } from './pull-request-watchers.js';
import { testRunWatcher } from './test-run-watcher.js';
import { trainRunWatcher } from './train-run-watcher.js';
import { workflowRunWatcher } from './workflow-run-watcher.js';

// Every event `GH.on` supports. Each `GH` calls each factory once, so a watcher can keep state between its polls.
export const definitions: (() => Watcher)[] = [
  pullRequestWatcher as () => Watcher,
  conflictWatcher as () => Watcher,
  activityWatcher as () => Watcher,
  mainWatcher as () => Watcher,
  issueWatcher as () => Watcher,
  workflowRunWatcher as () => Watcher,
  runsWatcher as () => Watcher,
  pullRequestHeadWatcher as () => Watcher,
  testRunWatcher as () => Watcher,
  trainRunWatcher as () => Watcher,
  pullRequestRecordWatcher as () => Watcher,
  finishedTrainRunsWatcher as () => Watcher,
];
