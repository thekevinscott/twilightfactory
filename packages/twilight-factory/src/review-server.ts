import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer, type Plugin, type ServerOptions } from "vite";
import { loadConfig } from "./config.js";
import { listReviewFiles, markReviewFileReviewed, reviewImagePath } from "./review-files.js";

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

const IMAGE_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
};

const json = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};

const serveImage = async (checkout: string, res: ServerResponse, hash: string, name: string) => {
  const image = await reviewImagePath(checkout, hash, name);
  if (image === undefined) { return json(res, 404, {}); }
  res.writeHead(200, { "content-type": IMAGE_TYPES[path.extname(name).slice(1).toLowerCase()] ?? "application/octet-stream" });
  createReadStream(image).pipe(res);
};

const answer = async (checkout: string, req: IncomingMessage, res: ServerResponse) => {
  const [hash = "", name = ""] = new URL(req.url ?? "/", "http://tf").pathname.split("/").filter(Boolean).map(decodeURIComponent);
  if (req.method === "POST" && name === "reviewed") {
    const { found, url } = await markReviewFileReviewed(checkout, hash);
    return json(res, found ? 200 : 404, { hash, url });
  }
  if (req.method !== "GET") { return json(res, 405, {}); }
  if (hash === "") { return json(res, 200, await listReviewFiles(checkout)); }
  return serveImage(checkout, res, hash, name);
};

// `/api/reviews` lists the review files; `/api/reviews/<hash>/<image>` serves an image beside one;
// POST `/api/reviews/<hash>/reviewed` marks one reviewed through a PR of its own (#1446, #1460).
const reviewApi = (checkout: string): Plugin => ({
  name: "tf-review-api",
  configureServer(server) {
    server.middlewares.use("/api/reviews", (req: IncomingMessage, res: ServerResponse) => {
      answer(checkout, req, res).catch(() => json(res, 500, {}));
    });
  },
});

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
      plugins: [reviewApi(checkout)],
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
