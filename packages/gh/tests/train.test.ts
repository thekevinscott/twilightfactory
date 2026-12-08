import { expect, test } from "vitest";
import * as gh from "../src/index.js";

// #1739: with merge = "train", tests.yml runs on a train/<n> branch and tf reads its result back.

const repo = "owner/name";

const json = (body: unknown, status = 200) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const apiRun = (id: number, conclusion: string | null) => ({
  id,
  status: conclusion === null ? "in_progress" : "completed",
  conclusion,
  created_at: "2026-12-08T01:00:00Z",
  head_sha: `sha${id}`,
  display_title: "Tests (plain)",
  html_url: `https://github.com/${repo}/actions/runs/${id}`,
});

const fake = (runsByBranch: Record<string, unknown[]>, sent: { method: string; path: string; body: unknown }[] = []) => {
  const fetch = async (url: string, init: { method?: string; body?: string } = {}) => {
    const { pathname, searchParams } = new URL(url);
    sent.push({ method: init.method ?? "GET", path: pathname, body: init.body ? JSON.parse(init.body) : undefined });
    if (pathname.endsWith("/dispatches")) { return json(null, 204); }
    const runs = runsByBranch[searchParams.get("branch") ?? ""] ?? [];
    return json({ total_count: runs.length, workflow_runs: runs });
  };
  return gh.client("token", { request: { fetch } });
};

test("startTrainRun dispatches tests.yml on the train's branch", async () => {
  const sent: { method: string; path: string; body: unknown }[] = [];
  await gh.startTrainRun(fake({}, sent), repo, 3, "plain");
  expect(sent).toContainEqual({
    method: "POST",
    path: "/repos/owner/name/actions/workflows/tests.yml/dispatches",
    body: { ref: "train/3", inputs: { kind: "plain" } },
  });
});

test("trainRun reads the newest tests.yml run on the train's branch", async () => {
  const github = fake({ "train/3": [apiRun(9, "success"), apiRun(8, "failure")], main: [apiRun(7, "failure")] });
  expect((await gh.trainRun(github, repo, 3))?.id).toBe(9);
});

test("trainRun is null before the train has a run", async () => {
  expect(await gh.trainRun(fake({ main: [apiRun(7, "success")] }), repo, 3)).toBeNull();
});
