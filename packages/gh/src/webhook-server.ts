import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createNodeMiddleware, Webhooks } from "@octokit/webhooks";

const quiet = { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined };

// Takes signed webhook deliveries on a localhost port and hands each event's name on. Resolves once it listens.
export const webhookServer = async (secret: string, onEvent: (name: string) => void) => {
  const webhooks = new Webhooks({ secret });
  webhooks.onAny(({ name }) => onEvent(name));
  const server = createServer(createNodeMiddleware(webhooks, { path: "/", log: quiet }));
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}/`, close: () => server.close() };
};
