import { expect, test, vi } from "vitest";
import * as gh from "../src/index.js";

const repo = "owner/name";
const api = "https://api.github.com/repos/owner/name";

const apiRun = (display_title: string, id: number, conclusion: string | null = "success", status = "completed") => ({
  id,
  status,
  conclusion,
  created_at: "2026-11-24T10:00:00Z",
  head_sha: "abcdef0123",
  display_title,
  html_url: `https://github.com/${repo}/actions/runs/${id}`,
});
const run = (displayTitle: string, id: number, conclusion = "success", status = "completed"): gh.Run => ({
  id,
  status,
  conclusion,
  createdAt: "2026-11-24T10:00:00Z",
  headSha: "abcdef0123",
  displayTitle,
  url: `https://github.com/${repo}/actions/runs/${id}`,
});

interface Answers {
  runs: unknown[];
  head: string;
  issues: unknown[];
  jobs?: unknown;
  annotations?: unknown;
}

// The client pool keeps answers per token, so each fake gets a token of its own.
let fakes = 0;

// Answers by URL, since the reads go out together.
const fake = (answers: Answers) => {
  const paths: string[] = [];
  const fetch = async (url: string) => {
    const [path] = url.slice(api.length).split("?");
    paths.push(path ?? "");
    const routes: Record<string, unknown> = {
      [`/actions/workflows/${gh.WORKFLOW}/runs`]: { workflow_runs: answers.runs },
      "/commits/HEAD": { sha: answers.head },
      "/issues": answers.issues,
    };
    const body = routes[path ?? ""] ?? (path?.endsWith("/jobs") ? answers.jobs : answers.annotations);
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  };
  fakes += 1;
  return { github: gh.client(`main-events-${fakes}`, { request: { fetch } }), paths };
};

const first = async <K extends keyof gh.GHEvents>(answers: Answers, type: K) => {
  const { github } = fake(answers);
  const hub = new gh.GH({ github, repo, interval: 60_000 });
  const values = gh.stream(hub, type);
  const { value } = await values.next();
  await values.return?.();
  await hub.stop();
  return value;
};

const plain = { runs: [apiRun("Tests (plain)", 3), apiRun("Tests (measured)", 2, "failure"), apiRun("Tests (measured)", 1)], head: "abc", issues: [] };

test("main.run is the newest tested run, read at once", async () => {
  expect(await first(plain, "main.run")).toEqual(run("Tests (plain)", 3));
});

test.for(["startup_failure", "skipped", "neutral"])("main.run skips a %s run", async conclusion => {
  expect(await first({ ...plain, runs: [apiRun("Tests (plain)", 2, conclusion), apiRun("Tests (plain)", 1, "failure")] }, "main.run"))
    .toEqual(run("Tests (plain)", 1, "failure"));
});

test("main.run reports a run in progress with an empty conclusion", async () => {
  expect(await first({ ...plain, runs: [apiRun("Tests (plain)", 1, null, "in_progress")] }, "main.run"))
    .toEqual(run("Tests (plain)", 1, "", "in_progress"));
});

test("main.run is null with no runs", async () => {
  expect(await first({ ...plain, runs: [] }, "main.run")).toBeNull();
});

test("main.run reads a run cancelled by a job timeout as timed_out", async () => {
  const answers = {
    ...plain,
    runs: [apiRun("Tests (plain)", 2, "cancelled"), apiRun("Tests (plain)", 1)],
    jobs: { jobs: [{ id: 20, conclusion: "cancelled" }] },
    annotations: [{ message: "The job has exceeded the maximum execution time of 30m0s" }],
  };
  expect(await first(answers, "main.run")).toEqual(run("Tests (plain)", 2, "timed_out"));
});

test("main.run skips a run cancelled by hand", async () => {
  const answers = {
    ...plain,
    runs: [apiRun("Tests (plain)", 2, "cancelled"), apiRun("Tests (plain)", 1, "failure")],
    jobs: { jobs: [{ id: 20, conclusion: "cancelled" }] },
    annotations: [{ message: "The run was canceled by @someone." }],
  };
  expect(await first(answers, "main.run")).toEqual(run("Tests (plain)", 1, "failure"));
});

test("main.measured_run skips plain runs", async () => {
  expect(await first(plain, "main.measured_run")).toEqual(run("Tests (measured)", 2, "failure"));
});

test("main.measured_run is null with no measured run", async () => {
  expect(await first({ ...plain, runs: [apiRun("Tests (plain)", 1)] }, "main.measured_run")).toBeNull();
});

test.for([
  ["a measured run", "measured"],
  ["a plain run", "plain"],
] as const)("main.red_run after %s went red has the kind to confirm with", async ([, kind]) => {
  const runs = [apiRun("Tests (plain)", 3, null, "in_progress"), apiRun(`Tests (${kind})`, 2, "failure"), apiRun("Tests (measured)", 1)];
  const red = await first({ ...plain, runs }, "main.red_run");
  expect(red && gh.runKind(red)).toBe(kind);
});

test("main.red_run is null with no red run", async () => {
  expect(await first({ ...plain, runs: [apiRun("Tests (plain)", 1)] }, "main.red_run")).toBeNull();
});

test("main.head is the sha of the default branch", async () => {
  expect(await first(plain, "main.head")).toBe("abc");
});

test("main.red_issues are the open issues labelled red, not pull requests", async () => {
  expect(await first({ ...plain, issues: [{ number: 4 }, { number: 5, pull_request: {} }] }, "main.red_issues")).toEqual([4]);
});

test("a value fires again only when it changes, even back to an earlier one", async () => {
  const answers: Answers = { ...plain };
  const { github } = fake(answers);
  const hub = new gh.GH({ github, repo, interval: 5 });
  const heads: string[] = [];
  hub.on("main.head", ({ data }) => void heads.push(data));
  await vi.waitFor(() => expect(heads).toEqual(["abc"]));
  answers.head = "def";
  await vi.waitFor(() => expect(heads).toEqual(["abc", "def"]));
  answers.head = "abc";
  await vi.waitFor(() => expect(heads).toEqual(["abc", "def", "abc"]));
  await hub.stop();
});

test("startRun and fileIssue are the only main calls left", () => {
  for (const cut of ["lastRun", "lastMeasuredRun", "head", "openRedIssue", "confirmFix"]) {
    expect(cut in gh).toBe(false);
  }
  expect(typeof gh.startRun).toBe("function");
  expect(typeof gh.fileIssue).toBe("function");
});

test("only the values something listens to are read", async () => {
  const { github, paths } = fake(plain);
  const hub = new gh.GH({ github, repo, interval: 60_000 });
  const heads = gh.stream(hub, "main.head");
  await heads.next();
  await hub.stop();
  expect(paths).toEqual(["/commits/HEAD"]);
});

test("a listener that joins after the first read hears its value at once", async () => {
  const { github } = fake(plain);
  const hub = new gh.GH({ github, repo, interval: 60_000 });
  const runs = gh.stream(hub, "main.run");
  await runs.next();
  await runs.return?.();
  const issues = gh.stream(hub, "main.red_issues");
  expect((await issues.next()).value).toEqual([]);
  const again = gh.stream(hub, "main.run");
  expect((await again.next()).value).toEqual(run("Tests (plain)", 3));
  await hub.stop();
});
