import type { Watcher } from "./events.js";
import { mainWatcher } from "./main-watcher.js";
import { conflictWatcher, pullRequestWatcher } from "./pull-request-watchers.js";

// Every event `GH.on` supports. Each `GH` calls each factory once, so a watcher can keep state between its polls.
export const definitions: (() => Watcher)[] = [pullRequestWatcher as () => Watcher, conflictWatcher as () => Watcher, mainWatcher as () => Watcher];
