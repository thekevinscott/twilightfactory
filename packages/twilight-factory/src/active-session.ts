import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

// One Claude Code session per repository writes: the oldest whose tf-session unit runs. tf's loop answers
// for it over HTTP on a Unix socket, and derives it from systemd on every call, so a restart changes nothing.

// Calls the mod makes before it changes anything.
const WRITES = new Set(["agent", "release", "approve", "reject", "dispatch", "review", "close", "claim"]);

const unitName = (repo: string) => repo.replaceAll(/[^A-Za-z0-9]+/g, "-");

export const socketPath = (repo: string) => path.join(process.env.XDG_RUNTIME_DIR || tmpdir(), "twilightfactory", `${unitName(repo)}.sock`);

// Field 22 of /proc/<pid>/stat. Split after the command name, which may hold spaces, the list starts at field 3.
const startTime = (pid: string) => {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    return Number(stat.slice(stat.lastIndexOf(") ") + 2).split(" ")[19]);
  } catch {
    return Number.NaN;
  }
};

export const activeSession = async (repo: string): Promise<string | undefined> => {
  const prefix = `tf-session-${unitName(repo)}-`;
  const { stdout } = await promisify(execFile)("systemctl", ["--user", "list-units", "--plain", "--no-legend", "--state=active", `${prefix}*.service`]);
  const sessions = stdout
    .split("\n")
    .map(line => line.trim().split(" ")[0] ?? "")
    .filter(unit => unit.startsWith(prefix) && unit.endsWith(".service"))
    .map(unit => unit.slice(prefix.length, -".service".length))
    .flatMap(pid => {
      const started = startTime(pid);
      return Number.isNaN(started) ? [] : [{ pid, started }];
    });
  return sessions.sort((a, b) => a.started - b.started)[0]?.pid;
};

export const serveActiveSession = (repo: string) => {
  const file = socketPath(repo);
  mkdirSync(path.dirname(file), { recursive: true });
  // systemd keeps the loop single, so a socket already there is left by a loop that died.
  rmSync(file, { force: true });
  const server = createServer(async (req, res) => {
    const reply = (status: number, body: object) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    const url = new URL(req.url ?? "/", "http://tf");
    const active = (await activeSession(repo).catch(() => undefined)) ?? null;
    if (req.method === "GET" && url.pathname === "/active") { return reply(200, { session: active }); }
    const action = /^\/write\/(?<action>[a-z-]+)$/.exec(url.pathname)?.groups?.action;
    if (req.method !== "POST" || !action || !WRITES.has(action)) { return reply(404, { error: `no such call: ${req.method} ${url.pathname}` }); }
    return url.searchParams.get("session") === active ? reply(200, { honored: true }) : reply(403, { readOnly: true, session: active });
  });
  server.listen(file);
  return server;
};

export const askLoop = (repo: string, method: "GET" | "POST", pathname: string) =>
  new Promise<{ status: number; body: Record<string, unknown> }>((resolve, reject) => {
    const req = request({ socketPath: socketPath(repo), method, path: pathname }, res => {
      let data = "";
      res.on("data", (chunk: Buffer) => { data += chunk.toString(); });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: JSON.parse(data) }));
    });
    req.on("error", reject);
    req.end();
  });
