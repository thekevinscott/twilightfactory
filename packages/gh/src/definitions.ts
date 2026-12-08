import type { Watcher } from "./events.js";
import { issueWatcher } from "./issue-watchers.js";
import { mainWatcher } from "./main-watcher.js";
import { pullRequestCheckWatcher, pullRequestHeadWatcher, pullRequestRunWatcher } from "./pull-request-head-watchers.js";
import { activityWatcher, conflictWatcher, pullRequestWatcher } from "./pull-request-watchers.js";
import { testRunWatcher } from "./test-run-watcher.js";
import { workflowRunWatcher } from "./workflow-run-watcher.js";

// Every event `GH.on` supports. Each `GH` calls each factory once, so a watcher can keep state between its polls.
export const definitions: (() => Watcher)[] = [
  pullRequestWatcher as () => Watcher,
  conflictWatcher as () => Watcher,
  activityWatcher as () => Watcher,
  mainWatcher as () => Watcher,
  issueWatcher as () => Watcher,
  workflowRunWatcher as () => Watcher,
  pullRequestHeadWatcher as () => Watcher,
  pullRequestRunWatcher as () => Watcher,
  pullRequestCheckWatcher as () => Watcher,
  testRunWatcher as () => Watcher,
];
