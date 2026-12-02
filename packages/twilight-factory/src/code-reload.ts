import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { codeVersion, loadedVersion } from "./code-version.js";

// after_pull rebuilt tf: Pi's reload runs the new code in this session (hot-reload.ts), and the chat stays.
// Pi can't reload during a turn, so a reload then waits for the turn to end.
export const codeReload = (pi: ExtensionAPI) => {
  let reloadWhenSettled = false;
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
  return (ctx: ExtensionContext, onNotice: (text: string) => void) => () => {
    if (codeVersion() === loadedVersion) { return; }
    onNotice("reloading: its code changed");
    if (ctx.isIdle()) {
      reload();
    } else {
      reloadWhenSettled = true;
    }
  };
};
