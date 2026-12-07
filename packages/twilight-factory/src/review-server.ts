import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createServer, type ServerOptions } from "vite";
import { loadConfig } from "./config.js";

const MARK = "x-tf-review";
const FIRST_PORT = 41_000;
const PORTS = 1000;

// The port comes from the checkout, so every session of one checkout finds the server another started.
export const reviewPort = (checkout: string) => FIRST_PORT + (createHash("sha256").update(checkout).digest().readUInt32BE(0) % PORTS);

const serving = async (url: string) => {
  const answer = await fetch(url, { signal: AbortSignal.timeout(2000) }).catch(() => undefined);
  return answer?.headers.get(MARK) === "1";
};

// The URL names the configured host, so the page opens from another machine and the check below finds a server
// bound to that host alone.
const urlHost = (host: unknown) => {
  if (typeof host !== "string" || host === "") { return "localhost"; }
  return host.includes(":") ? `[${host}]` : host;
};

// Prints the review site's URL: at once when a server for this checkout already answers, else once it has
// started one, which then runs until this process ends.
export const reviewServer = async (checkout: string) => {
  // A broken config shows in tf's status; the review still opens on the defaults.
  const options: ServerOptions = (await loadConfig(checkout).catch(() => undefined))?.review?.server ?? {};
  const port = options.port ?? reviewPort(checkout);
  const url = `http://${urlHost(options.host)}:${port}/`;
  if (!(await serving(url))) {
    const server = await createServer({
      configFile: false,
      root: fileURLToPath(new URL("../review-site", import.meta.url)),
      logLevel: "silent",
      clearScreen: false,
      server: {
        // "localhost" can bind ::1 alone, while clients that resolve localhost to 127.0.0.1 get refused (#1216).
        host: "127.0.0.1",
        strictPort: true,
        ...options,
        port,
        headers: { ...options.headers, [MARK]: "1" },
      },
    });
    await server.listen();
  }
  process.stdout.write(`${url}\n`);
};
