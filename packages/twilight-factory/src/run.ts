import { tfCore } from "./core.js";

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

// tf's loop with no screen: it prints what a screen would show, each line once until it changes.
// It starts no agents yet (#544), so nothing fixes a failed main and no pass that would start one runs.
export const run = (cwd: string) => {
  const last = new Map<string, string>();
  const print = (kind: string, text: string | undefined) => {
    if (last.get(kind) === text) { return; }
    last.set(kind, text ?? "");
    if (text !== undefined) { process.stdout.write(`${kind}: ${text}\n`); }
  };
  const core = tfCore({
    cwd,
    screen: {
      signIn: verification => print("sign in", verification && `enter ${verification.userCode} at ${verification.verificationUri}`),
      state: (text, running) => print("main", running ? `${text} (${running} run in progress)` : text),
      warn: warning => print("warning", warning),
      issues: issues => print("issues", `${issues.length} open`),
      fail: text => print("issues", text),
      review: ({ text }) => print("review", text),
      notify: text => process.stdout.write(`${text}\n`),
    },
    agents: {
      onRed: async () => undefined,
      tendFixer: async () => undefined,
      tend: async () => undefined,
      showRed: async () => undefined,
    },
  });
  const onError = (error: unknown) => process.stderr.write(`tf: ${message(error)}\n`);
  void core.show();
  void core.start({ closed: { onNotice: text => process.stdout.write(`${text}\n`), onBuilt: () => undefined }, onError });
};
