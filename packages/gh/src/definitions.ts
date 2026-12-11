import type { Watcher } from './events.js';
import { issueWatcher } from './issue-watchers.js';
import { mainWatcher } from './main-watcher.js';
import { rulesetWatcher } from './rulesets.js';
import { mergeStateWatcher } from './merge-state-watcher.js';
import { runsWatcher } from './runs-watcher.js';
import { pullRequestHeadWatcher } from './pull-request-head-watchers.js';
import { pullRequestRecordWatcher } from './pull-request-records.js';
import { releaseWatcher } from './release-watcher.js';
import { activityWatcher, conflictWatcher, pullRequestWatcher } from './pull-request-watchers.js';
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
  trainRunWatcher as () => Watcher,
  pullRequestRecordWatcher as () => Watcher,
  rulesetWatcher as () => Watcher,
  mergeStateWatcher as () => Watcher,
  releaseWatcher as () => Watcher,
];
