import { expect, test, vi } from "vitest";
import { issue, run, setup } from "./fake-repo.js";

const sleep = (ms: number) => new Promise(resolve => {
  setTimeout(resolve, ms);
});

// A 304 costs no rate limit; every other answer, GraphQL included, does.
test("an unchanged repo costs zero rate-limited calls per poll", async () => {
  const { hub, state, requests } = setup();
  state.issues = [
    issue(1, { comments: 2 }),
    issue(2, { labels: [{ name: "red" }] }),
    issue(3, { pull_request: { url: "pulls/3" } }),
  ];
  state.runs = [run(10)];
  for (const family of ["issues", "issue_comment", "workflow_run", "pull_request", "main"] as const) {
    hub.on(family, () => undefined);
  }
  // Long enough for every watcher to poll a few times and settle on its steady-state reads.
  await sleep(150);
  await hub.idle();
  const settled = requests.length;
  await vi.waitFor(() => expect(requests.length).toBeGreaterThan(settled + 20));
  await hub.stop();
  expect(requests.slice(settled).filter(({ status }) => status !== 304)).toEqual([]);
});

test("an unchanged repo never asks GraphQL", async () => {
  const { hub, state, requests } = setup();
  state.issues = [issue(1, { comments: 5 }), issue(2, { comments: 1, pull_request: { url: "pulls/2" } })];
  hub.on("issue_comment", () => undefined);
  await sleep(100);
  await hub.stop();
  expect(requests.filter(({ url }) => url.endsWith("/graphql"))).toEqual([]);
});

test("a poll honors X-Poll-Interval", async () => {
  const { hub, state, requests } = setup();
  state.pollInterval = 60;
  hub.on("issues", () => undefined);
  await vi.waitFor(() => expect(requests.length).toBeGreaterThan(0));
  await sleep(100);
  await hub.stop();
  expect(requests).toHaveLength(1);
});

// #1615: a close re-reads the issues it may have unblocked inside the poll's one GraphQL query, not one REST read each.
test("a close with three blocked issues open sends no per-issue REST read", async () => {
  const { hub, state, requests } = setup();
  const blocked = { blocked_by: 1, total_blocked_by: 1, blocking: 0, total_blocking: 0 };
  state.issues = [issue(1, { updated_at: new Date().toISOString() }), ...[2, 3, 4].map(number => issue(number, { issue_dependencies_summary: blocked }))];
  const seen: string[] = [];
  hub.on("issues", ({ type, data }) => void seen.push(`${type} ${(data as { number: number }).number}`));
  await vi.waitFor(() => expect(seen).toHaveLength(4));
  await hub.idle();
  const before = requests.length;
  const at = new Date(Date.now() + 1000).toISOString();
  state.issues = [
    issue(1, { state: "closed", closed_at: at, updated_at: at }),
    ...[2, 3, 4].map(number => issue(number, { issue_dependencies_summary: { ...blocked, blocked_by: 0 } })),
  ];
  await vi.waitFor(() => expect(seen.filter(entry => entry.startsWith("issues.edited"))).toHaveLength(3));
  await hub.stop();
  const after = requests.slice(before);
  expect(after.filter(({ url }) => /\/issues\/\d+$/.test(new URL(url).pathname))).toEqual([]);
  expect(after.filter(({ url }) => url.endsWith("/graphql"))).toHaveLength(1);
});
