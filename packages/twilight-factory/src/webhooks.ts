import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import * as gh from "twilight-gh";

// Relays the repo's webhooks to the loop through `gh webhook forward` (the cli/gh-webhook extension, #744): no public
// endpoint, and the hook lives only while the forwarder runs. A delivery only pings the hub, which reads the inputs it
// moves; deliveries missed while the forwarder is down are caught by the slow poll. A forwarder that exits is started
// again after `retry` ms.
export const forwardWebhooks = async (repo: string, hub: gh.Subscriptions, retry: number, onError: (error: unknown) => void) => {
  const secret = randomBytes(32).toString("hex");
  const server = await gh.webhookServer(secret, name => hub.deliver(name));
  const events = Object.keys(gh.webhookRoutes).join(",");
  let child: ChildProcess | undefined;
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  const start = () => {
    let stderr = "";
    child = spawn("gh", ["webhook", "forward", `--repo=${repo}`, `--events=${events}`, `--url=${server.url}`, `--secret=${secret}`], {
      stdio: ["ignore", "ignore", "pipe"],
    });
    child.stderr?.on("data", (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-2000); });
    child.on("error", onError);
    child.on("exit", code => {
      if (stopped) { return; }
      const last = stderr.trim().split("\n").at(-1);
      const reason = last ? `: ${last}` : "";
      onError(new Error(`webhook forward exited (${code ?? "signal"})${reason}`));
      timer = setTimeout(start, retry);
    });
  };
  start();
  return () => {
    stopped = true;
    clearTimeout(timer);
    child?.kill();
    server.close();
  };
};
