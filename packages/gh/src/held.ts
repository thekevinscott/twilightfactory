import type { Octokit } from "@octokit/rest";
import { LRUCache } from "lru-cache";

type Response = Awaited<ReturnType<Octokit["request"]>>;

// Every read's last answer per pool, GraphQL queries included, so a client made with `held` answers from what the
// pool's other clients already read and sends nothing (#1391).
const helds = new Map<string, LRUCache<string, Response>>();

const heldOf = (pool: string) => {
  const existing = helds.get(pool);
  if (existing) { return existing; }
  const created = new LRUCache<string, Response>({ max: 2000 });
  helds.set(pool, created);
  return created;
};

export class NotHeldError extends Error {
  override name = "NotHeldError";
}

interface Asked { method?: string; url?: string; query?: unknown }
interface Sent { method: string; url: string; headers: Record<string, unknown>; body?: unknown }

const isRead = ({ method, url, query }: Asked) =>
  url === "/graphql" ? typeof query === "string" && !/^\s*mutation\b/.test(query) : method === "GET";

export const holder = (pool: string, asked: Asked, { method, url, headers, body }: Sent) => {
  const read = isRead(asked);
  const key = `${method} ${url} ${String(headers.accept)} ${body === undefined ? "" : JSON.stringify(body)}`;
  return {
    answer: (): Response => {
      const answer = read ? heldOf(pool).get(key) : undefined;
      if (!answer) { throw new NotHeldError(`not held: ${method} ${url}`); }
      return answer;
    },
    keep: (response: Response) => {
      if (read) { heldOf(pool).set(key, response); }
    },
  };
};
