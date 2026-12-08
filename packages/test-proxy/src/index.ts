import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Kind, parse } from "graphql";
import { generateCACertificate, getLocal, type CompletedRequest } from "mockttp";
import { fetch as undiciFetch, ProxyAgent } from "undici";

export interface Request {
  method: string;
  url: string;
  authorization: string | null;
  ifNoneMatch?: string;
  body: string;
}

export interface Session {
  id: string;
  /** Proxy and CA variables for a child process. */
  env: Record<string, string>;
  /** A fetch routed through this session, for code under test that runs in the test's own process. */
  fetch: typeof undiciFetch;
  requests: Request[];
  next: (match: (request: Request) => boolean) => Promise<Request>;
}

export interface Proxy {
  url: string;
  caFile: string;
  /** `fixture` is a folder of `<host>/<path>.json` files; an existing `id` returns that session with the fixture set. */
  session: (fixture?: string, id?: string) => Session;
  /** What `refuse` named since the last call, as `<reason>: <method> <url>`. */
  refused: () => string[];
  stop: () => Promise<void>;
}

/** A reason to fail the spec that sent `request`, or undefined to let it pass. The request is answered either way. */
export type Refuse = (request: Request, headers: Record<string, string | string[] | undefined>) => string | undefined;

/**
 * replay answers from the session's fixture folder and never touches the network.
 * record passes through and saves 200 JSON answers to `recordings`; live passes through.
 */
export type Mode = "replay" | "record" | "live";

const fixtureBase = (dir: string, url: string) => {
  const { host, pathname } = new URL(url);
  return path.join(dir, host, pathname);
};

// After the path's last segment: `#<operation>`, `?<query>`, `@<step>`, `.<status>`, each optional, in that order.
const FIXTURE_NAME = /^(?:#(?<operation>[^?@.]+))?(?:\?(?<query>[^@]*?))?(?:@(?<step>\d+))?(?:\.(?<status>\d{3}))?\.json$/;

interface Graphql { name?: string; variables: [string, string][] }

const firstOperationName = (query: string) => {
  try {
    return parse(query).definitions.find((definition) => definition.kind === Kind.OPERATION_DEFINITION)?.name?.value;
  } catch {
    // An unparsable query has no operation name; its variables still match.
  }
};

const graphqlOperation = (body: string | undefined): Graphql | null => {
  try {
    const { query, operationName, variables } = JSON.parse(body ?? "");
    if (typeof query !== "string") { return null; }
    const name = operationName ?? firstOperationName(query);
    const scalars = Object.entries(variables ?? {}).filter(([, value]) => value === null || typeof value !== "object");
    return { name, variables: scalars.map(([key, value]) => [key, String(value)]) };
  } catch {
    return null;
  }
};

interface Candidate { file: string; key: string; rank: number; step?: number; status: number }

const candidate = (file: string, name: string, graphql: Graphql | null, params: URLSearchParams): Candidate[] => {
  const parts = file.startsWith(name) ? FIXTURE_NAME.exec(file.slice(name.length))?.groups : undefined;
  if (!parts) { return []; }
  const { operation, query = "", step, status } = parts;
  if (operation !== undefined && operation !== graphql?.name) { return []; }
  const wanted = [...new URLSearchParams(query)];
  if (wanted.some(([param, value]) => !params.getAll(param).includes(value))) { return []; }
  return [{
    file,
    key: `#${operation ?? ""}?${query}`,
    rank: (operation === undefined ? 0 : 1000) + wanted.length,
    step: step === undefined ? undefined : Number(step),
    status: status === undefined ? 200 : Number(status),
  }];
};

/**
 * `<path>.json` answers 200 and `<path>.<status>.json` that status; `000` never answers. `?<query>` narrows a file to requests carrying
 * those params (GraphQL variables count too), `#<operation>` to a GraphQL operation, and `@<n>` files answer in turn.
 * The most specific match wins; `calls` holds each sequence's position.
 */
export const findFixture = (
  dir: string,
  url: string,
  { body, calls }: { body?: string; calls?: Map<string, number> } = {},
): { status: number; body: Buffer; headers: Record<string, string> } | undefined => {
  const base = fixtureBase(dir, url);
  const parent = path.dirname(base);
  const name = path.basename(base);
  if (!existsSync(parent)) { return; }
  const graphql = graphqlOperation(body);
  const params = new URLSearchParams([...new URLSearchParams(new URL(url).search), ...(graphql?.variables ?? [])]);
  const files = readdirSync(parent).flatMap((file) => candidate(file, name, graphql, params));
  const [best] = files.toSorted((a, b) => b.rank - a.rank || a.key.localeCompare(b.key));
  if (!best) { return; }
  const group = files.filter(({ key }) => key === best.key);
  const steps = group.filter(({ step }) => step !== undefined).toSorted((a, b) => (a.step ?? 0) - (b.step ?? 0));
  let chosen = group.toSorted((a, b) => Number(a.status !== 200) - Number(b.status !== 200))[0] ?? best;
  if (steps.length > 0) {
    const sequence = path.join(parent, name + best.key);
    const call = calls?.get(sequence) ?? 0;
    calls?.set(sequence, call + 1);
    chosen = steps[Math.min(call, steps.length - 1)] ?? best;
  }
  const headersFile = path.join(parent, chosen.file.replace(/\.json$/, ".headers.json"));
  const headers = existsSync(headersFile) ? (JSON.parse(readFileSync(headersFile, "utf8")) as Record<string, string>) : {};
  return { status: chosen.status, body: readFileSync(path.join(parent, chosen.file)), headers };
};

const TAG = "socket-metadata:";

export const startProxy = async (
  { mode = "replay", recordings, refuse }: { mode?: Mode; recordings?: string; refuse?: Refuse } = {},
): Promise<Proxy> => {
  const ca = await generateCACertificate({ subject: { commonName: "test-proxy CA" } });
  const caFile = path.join(mkdtempSync(path.join(tmpdir(), "test-proxy-ca-")), "ca.pem");
  writeFileSync(caFile, ca.cert);
  const server = getLocal({ https: ca });
  await server.start();
  const url = `http://127.0.0.1:${server.port}`;

  type State = Session & {
    fixture?: string;
    calls: Map<string, number>;
    answered: Set<Request>;
    waiting: [(request: Request) => boolean, (request: Request) => void][];
  };
  const sessions = new Map<string, State>();
  const unanswered = new Map<string, { session: State; request: Request }>();
  // `next` waits for the answer, so a test that switches fixtures after it can't change that answer.
  const answer = ({ id }: { id: string }) => {
    const entry = unanswered.get(id);
    if (!entry) { return; }
    unanswered.delete(id);
    const { session, request } = entry;
    session.answered.add(request);
    const ready = session.waiting.filter(([match]) => match(request));
    session.waiting = session.waiting.filter((waiter) => !ready.includes(waiter));
    for (const [, resolve] of ready) { resolve(request); }
  };
  await server.on("response", answer);
  await server.on("abort", answer);
  let refusals: string[] = [];
  const refused = () => {
    const taken = refusals;
    refusals = [];
    return taken;
  };
  const sessionOf = (req: CompletedRequest) => {
    const tag = req.tags.find((t) => t.startsWith(TAG));
    return tag ? sessions.get(tag.slice(TAG.length)) : undefined;
  };
  const record = async (req: CompletedRequest) => {
    const { authorization, "if-none-match": ifNoneMatch } = req.headers;
    const request: Request = {
      method: req.method,
      url: req.url,
      authorization: typeof authorization === "string" ? authorization : null,
      ifNoneMatch: typeof ifNoneMatch === "string" ? ifNoneMatch : undefined,
      body: (await req.body.getText()) ?? "",
    };
    const reason = refuse?.(request, req.headers);
    if (reason !== undefined) { refusals.push(`${reason}: ${request.method} ${request.url}`); }
    const session = sessionOf(req);
    if (!session) { return; }
    session.requests.push(request);
    unanswered.set(req.id, { session, request });
    return { session, request };
  };

  if (mode === "replay") {
    await server.forAnyRequest().thenCallback(async (req) => {
      const { session, request } = (await record(req)) ?? {};
      const found = session?.fixture ? findFixture(session.fixture, req.url, { body: request?.body, calls: session.calls }) : undefined;
      if (!found) { return { statusCode: 502, body: `no fixture for ${req.url}` }; }
      if (found.status === 0) { return new Promise<never>(() => { /* 000: a server that never answers */ }); }
      // As GitHub does: a fixture whose `etag` header matches answers 304 with no body.
      if (found.headers.etag !== undefined && found.headers.etag === request?.ifNoneMatch) {
        return { statusCode: 304, headers: found.headers };
      }
      return { statusCode: found.status, body: found.body, headers: { "content-type": "application/json", ...found.headers } };
    });
  } else {
    await server.forAnyRequest().thenPassThrough({
      beforeRequest: async (req) => { await record(req); },
      beforeResponse: async (res, req) => {
        if (mode !== "record" || !recordings || res.statusCode !== 200) { return; }
        if (!res.headers["content-type"]?.includes("json")) { return; }
        const target = `${fixtureBase(recordings, req.url)}.json`;
        mkdirSync(path.dirname(target), { recursive: true });
        writeFileSync(target, `${JSON.stringify(await res.body.getJson(), null, 2)}\n`);
      },
    });
  }

  const agents: ProxyAgent[] = [];
  const session = (fixture?: string, id: string = randomUUID()) => {
    const existing = sessions.get(id);
    if (existing) {
      existing.fixture = fixture ?? existing.fixture;
      return existing;
    }
    const metadata = Buffer.from(JSON.stringify({ tags: [id] })).toString("base64url");
    const proxyUrl = `http://metadata:${metadata}@127.0.0.1:${server.port}`;
    let agent: ProxyAgent | undefined;
    const dispatcher = () => {
      if (!agent) {
        agent = new ProxyAgent({ uri: proxyUrl, requestTls: { ca: ca.cert } });
        agents.push(agent);
      }
      return agent;
    };
    const state: State = {
      id,
      fixture,
      env: {
        HTTPS_PROXY: proxyUrl,
        HTTP_PROXY: proxyUrl,
        NODE_USE_ENV_PROXY: "1",
        NODE_EXTRA_CA_CERTS: caFile,
        SSL_CERT_FILE: caFile,
      },
      // undici's own fetch: the global one is a separately bundled undici and may reject this agent.
      fetch: (input, init) => undiciFetch(input, { ...init, dispatcher: dispatcher() }),
      requests: [],
      calls: new Map(),
      answered: new Set(),
      waiting: [],
      next: (match) => new Promise((resolve) => {
        const found = state.requests.find((request) => state.answered.has(request) && match(request));
        if (found) { resolve(found); } else { state.waiting.push([match, resolve]); }
      }),
    };
    sessions.set(id, state);
    return state;
  };

  const stop = async () => {
    await Promise.all(agents.map((agent) => agent.close()));
    await server.stop();
  };
  return { url, caFile, session, refused, stop };
};

/** Runs `command` through a terminal factory (e.g. curtaincall's) with the session's proxy env. */
export const launch = <T>(
  terminal: (command: string, options: { env: Record<string, string>; cols?: number; rows?: number }) => T,
  command: string[],
  session: Pick<Session, "env">,
  { env = {}, cols, rows }: { env?: Record<string, string>; cols?: number; rows?: number } = {},
): T => terminal(command.join(" "), { cols, rows, env: { ...session.env, ...env } });
