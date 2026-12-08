import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer, type Plugin, type ServerOptions } from "vite";
import { askLoop } from "./active-session.js";
import { loadConfig } from "./config.js";
import { githubRepo } from "./github-repo.js";
import { listReviewFiles, markReviewFileReviewed, reviewImagePath, reviewPullRequest } from "./review-files.js";
import { signedIn } from "./state.js";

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

// tf's loop holds the checkout's one dirsql instance (#1474). Undefined when no loop answers, so the server reads alone.
const fromLoop = async (checkout: string, method: "GET" | "POST", pathname: string) => {
  const repo = await githubRepo(checkout).catch(() => undefined);
  const answer = repo === undefined ? undefined : await askLoop(repo, method, pathname).catch(() => undefined);
  if (answer === undefined) { return; }
  if (answer.status !== 200) { throw new Error(`tf's loop answered ${answer.status} to ${method} ${pathname}`); }
  return answer.body;
};

const query = (params: Record<string, string>) => new URLSearchParams(params).toString();

const list = async (checkout: string) => ((await fromLoop(checkout, "GET", "/reviews"))?.reviews as object[] | undefined) ?? listReviewFiles(checkout);

const imagePath = async (checkout: string, hash: string, name: string) => {
  const answer = await fromLoop(checkout, "GET", `/reviews/image?${query({ hash, name })}`);
  return answer ? ((answer.path as string | null) ?? undefined) : reviewImagePath(checkout, hash, name);
};

const mark = async (checkout: string, hash: string) =>
  ((await fromLoop(checkout, "POST", `/reviews/reviewed?${query({ hash })}`)) as { found: boolean; url?: string } | undefined)
  ?? markReviewFileReviewed(checkout, hash);

const pullRequest = async (checkout: string, hash: string) => {
  const answer = await fromLoop(checkout, "GET", `/reviews/pull-request?${query({ hash })}`);
  return answer ? ((answer.pullRequest as object | null) ?? undefined) : reviewPullRequest(checkout, hash, await signedIn(checkout));
};

const RETRY_MS = 1000;

// Only the loop watches the review files (#1474). Undefined when no loop answers.
const changed = async (checkout: string, seen: number) => {
  const answer = await fromLoop(checkout, "GET", `/reviews/changed?${query({ seen: String(seen) })}`).catch(() => undefined);
  return answer ? (answer.count as number) : undefined;
};

// Waits for the loop's first count before the server listens, so a change made once the URL prints reaches the page.
const followReviews = async (checkout: string, send: () => void) => {
  const follow = (seen: number) => {
    changed(checkout, seen).then(next => {
      if (next === undefined) { return setTimeout(() => follow(seen), RETRY_MS); }
      if (seen !== -1) { send(); }
      follow(next);
    }, () => undefined);
  };
  follow((await changed(checkout, -1)) ?? -1);
};

const serveImage = async (checkout: string, res: ServerResponse, hash: string, name: string) => {
  const image = await imagePath(checkout, hash, name);
  if (image === undefined) { return json(res, 404, {}); }
  res.writeHead(200, { "content-type": IMAGE_TYPES[path.extname(name).slice(1).toLowerCase()] ?? "application/octet-stream" });
  createReadStream(image).pipe(res);
};

const answer = async (checkout: string, req: IncomingMessage, res: ServerResponse) => {
  const [hash = "", name = ""] = new URL(req.url ?? "/", "http://tf").pathname.split("/").filter(Boolean).map(decodeURIComponent);
  if (req.method === "POST" && name === "reviewed") {
    const { found, url } = await mark(checkout, hash);
    return json(res, found ? 200 : 404, { hash, url });
  }
  if (req.method !== "GET") { return json(res, 405, {}); }
  if (hash === "") { return json(res, 200, await list(checkout)); }
  if (name === "pull-request") {
    const found = await pullRequest(checkout, hash);
    return found ? json(res, 200, found) : json(res, 404, {});
  }
  return serveImage(checkout, res, hash, name);
};

// `/api/reviews` lists the review files; `/api/reviews/<hash>/<image>` serves an image beside one;
// `/api/reviews/<hash>/pull-request` is a `target = "pr"` one's merged pull request (#1507);
// POST `/api/reviews/<hash>/reviewed` marks one reviewed through a PR of its own (#1446, #1460).
const reviewApi = (checkout: string): Plugin => ({
  name: "tf-review-api",
  async configureServer(server) {
    server.middlewares.use("/api/reviews", (req: IncomingMessage, res: ServerResponse) => {
      answer(checkout, req, res).catch(() => json(res, 500, {}));
    });
    // The page reloads its list on this event (#1482).
    await followReviews(checkout, () => server.ws.send({ type: "custom", event: "tf:reviews" }));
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
