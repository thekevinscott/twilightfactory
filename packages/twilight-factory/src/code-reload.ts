import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { builtVersion, codeVersion, loadedVersion } from "./code-version.js";

// tf's code on disk changed: Pi's reload runs the new code in this session (hot-reload.ts), and the chat stays.
// Pi can't reload during a turn, so a reload then waits for the turn to end.
export const codeReload = (pi: ExtensionAPI) => {
  let reloadWhenSettled = false;
  let stopWatching: (() => void) | undefined;
  const reload = () => pi.sendUserMessage("/tf-reload", { expandPromptTemplates: true });
  pi.registerCommand("tf-reload", {
    description: "Reload tf's code",
    handler: (_args, ctx) => ctx.reload(),
  });
  pi.on("agent_settled", () => {
    if (!reloadWhenSettled) { return; }
    reloadWhenSettled = false;
    reload();
  });
  pi.on("session_shutdown", () => {
    stopWatching?.();
    stopWatching = undefined;
  });
  // Starts watching the code for this session too, so a local rebuild reloads as well as after_pull's.
  return (ctx: ExtensionContext, onNotice: (text: string) => void) => {
    // The reload replaces this extension, so it is asked for once.
    let asked = false;
    const reloadIfChanged = () => {
      if (asked || codeVersion() === loadedVersion) { return; }
      asked = true;
      onNotice("reloading: its code changed");
      if (ctx.isIdle()) {
        reload();
      } else {
        reloadWhenSettled = true;
      }
    };
    stopWatching?.();
    stopWatching = watchCode(reloadIfChanged);
    return reloadIfChanged;
  };
};

const SECOND = 1000;
// Checks in a row that must read the same new build: a rebuild writes for a while, so a build counts once it holds still.
const STILL = 3;

// Any rebuild, not only after_pull's: a local build to preview a change reloads too (#501).
export const watchCode = (onChange: () => void, every = SECOND) => {
  let last: string | undefined;
  let still = 0;
  const timer = setInterval(() => {
    const version = builtVersion();
    still = version !== undefined && version === last ? still + 1 : 1;
    last = version;
    if (version === undefined || version === loadedVersion || still < STILL) { return; }
    onChange();
  }, every);
  timer.unref();
  return () => clearInterval(timer);
};
