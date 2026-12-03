import { Webhooks } from "@octokit/webhooks";
import { expect, test, vi } from "vitest";
import type * as gh from "../src/index.js";
import { issue, now, run, setup } from "./fake-repo.js";

const secret = "shh";
const longAgoClosed = "2020-01-02T00:00:00Z";

const comment = (id: number, body: string) => ({
  databaseId: id,
  body,
  url: `https://github.com/owner/name/issues/1#issuecomment-${id}`,
  createdAt: now(),
  author: { login: "someone" },
});

const types = (seen: gh.GitHubEvent[]) => seen.map(({ type, data }) => `${type} ${(data as { number?: number; id?: number }).number ?? (data as { id: number }).id}`);

test("the first poll fires each open issue, as a restart re-emits current state", async () => {
  const { hub, state, requested } = setup();
  state.issues = [issue(1), issue(2, { state: "closed", closed_at: "2020-01-02T00:00:00Z" }), issue(3, { pull_request: { url: "pulls/3" } })];
  const seen: gh.GitHubEvent[] = [];
  hub.on("issues", event => void seen.push(event));
  await requested();
  await hub.stop();
  expect(types(seen)).toEqual(["issues.opened 1"]);
});

test("issues fire opened, closed, reopened, edited, labeled and unlabeled", async () => {
  const { hub, state, requested } = setup();
  state.issues = [issue(1), issue(2, { labels: [{ name: "bug" }] }), issue(3, { state: "closed", closed_at: longAgoClosed })];
  const seen: gh.GitHubEvent[] = [];
  hub.on("issues", event => void seen.push(event));
  await requested(2);
  seen.length = 0;
  const at = now();
  state.issues = [
    issue(1, { state: "closed", closed_at: at, updated_at: at }),
    issue(2, { labels: [{ name: "red" }], title: "renamed", updated_at: at }),
    issue(3, { updated_at: at }),
    issue(4, { created_at: at, updated_at: at }),
  ];
  await vi.waitFor(() => expect(seen).toHaveLength(6));
  await hub.stop();
  expect(types(seen).toSorted()).toEqual([
    "issues.closed 1",
    "issues.edited 2",
    "issues.labeled 2",
    "issues.opened 4",
    "issues.reopened 3",
    "issues.unlabeled 2",
  ]);
  expect(seen.find(({ type }) => type === "issues.labeled")?.data).toMatchObject({ number: 2, label: "red", labels: ["red"] });
});

test("a new comment fires issue_comment.created from one GraphQL query", async () => {
  const { hub, state, requests, requested } = setup();
  state.issues = [issue(1, { comments: 1 }), issue(2, { pull_request: { url: "pulls/2" } })];
  state.comments.set(1, [comment(100, "old")]);
  const seen: gh.GitHubEvent[] = [];
  hub.on("issue_comment.created", event => void seen.push(event));
  await requested(2);
  const at = now();
  state.comments.set(1, [comment(100, "old"), comment(101, "new on the issue")]);
  state.comments.set(2, [comment(200, "new on the pull request")]);
  state.issues = [issue(1, { comments: 2, updated_at: at }), issue(2, { comments: 1, updated_at: at, pull_request: { url: "pulls/2" } })];
  await vi.waitFor(() => expect(seen).toHaveLength(2));
  await hub.stop();
  expect(seen.map(({ data }) => data)).toEqual([
    expect.objectContaining({ issue: 1, id: 101, body: "new on the issue", author: "someone" }),
    expect.objectContaining({ issue: 2, id: 200, body: "new on the pull request" }),
  ]);
  expect(requests.filter(({ url }) => url.endsWith("/graphql"))).toHaveLength(1);
});

test("workflow runs on main fire requested, in_progress and completed", async () => {
  const { hub, state, requested } = setup();
  state.runs = [run(10)];
  const seen: gh.GitHubEvent[] = [];
  hub.on("workflow_run", event => void seen.push(event));
  await requested();
  state.runs = [run(11, { status: "queued", conclusion: null }), run(10)];
  await vi.waitFor(() => expect(seen).toHaveLength(2));
  state.runs = [run(11, { status: "in_progress", conclusion: null }), run(10)];
  await vi.waitFor(() => expect(seen).toHaveLength(3));
  state.runs = [run(11, { conclusion: "failure" }), run(10)];
  await vi.waitFor(() => expect(seen).toHaveLength(4));
  await hub.stop();
  expect(types(seen)).toEqual([
    "workflow_run.completed 10",
    "workflow_run.requested 11",
    "workflow_run.in_progress 11",
    "workflow_run.completed 11",
  ]);
  expect(seen.at(-1)?.data).toMatchObject({ id: 11, status: "completed", conclusion: "failure" });
});

test("a webhook and the poll that follows it fire once", async () => {
  const { hub, state, requested } = setup({ secret });
  const seen: gh.GitHubEvent[] = [];
  hub.on("issue_comment.created", event => void seen.push(event));
  state.issues = [issue(1)];
  await requested(2);
  const at = now();
  const added = comment(300, "hello");
  const payload = JSON.stringify({
    action: "created",
    issue: { ...issue(1, { comments: 1, updated_at: at }) },
    comment: { id: 300, body: "hello", html_url: added.url, created_at: added.createdAt, user: { login: "someone" } },
    repository: { full_name: "owner/name" },
  });
  await hub.receive({ id: "c-300", name: "issue_comment", payload, signature: await new Webhooks({ secret }).sign(payload) });
  state.comments.set(1, [added]);
  state.issues = [issue(1, { comments: 1, updated_at: at })];
  await requested(2);
  await hub.stop();
  expect(seen.map(({ via, data }) => [via, (data as { id: number }).id])).toEqual([["webhook", 300]]);
});
