import { expect, test } from "vitest";
import * as gh from "../src/index.js";

const repo = "owner/name";
const api = "https://api.github.com";

interface Request {
  method: string;
  url: string;
  body: unknown;
}

const fakeGitHub = (protection: unknown) => {
  const requests: Request[] = [];
  const fetch = async (url: string, init: RequestInit) => {
    const method = init.method ?? "GET";
    requests.push({ method, url, body: init.body === undefined ? undefined : JSON.parse(String(init.body)) });
    if (method === "GET" && url.endsWith("/branches/main/protection")) {
      return protection === undefined
        ? Response.json({ message: "Branch not protected" }, { status: 404 })
        : Response.json(protection);
    }
    return Response.json({});
  };
  return { fetch, requests };
};

const writes = (requests: Request[]) => requests.filter(({ method }) => method !== "GET");

test("It protects main for trains and keeps train branches after a merge", async () => {
  const { fetch, requests } = fakeGitHub(undefined);
  await gh.setUpTrainRules(gh.client("gho_user", { request: { fetch } }), repo, "train");
  expect(writes(requests)).toEqual([
    {
      method: "PUT",
      url: `${api}/repos/${repo}/branches/main/protection`,
      body: {
        required_status_checks: { strict: true, checks: [{ context: "train" }] },
        enforce_admins: false,
        required_pull_request_reviews: { required_approving_review_count: 0 },
        restrictions: null,
      },
    },
    {
      method: "PATCH",
      url: `${api}/repos/${repo}`,
      body: { allow_merge_commit: true, delete_branch_on_merge: false },
    },
  ]);
});

test("It keeps main's other required checks and review rules", async () => {
  const { fetch, requests } = fakeGitHub({
    required_status_checks: { strict: false, checks: [{ context: "Main is green", app_id: 15_368 }] },
    enforce_admins: { enabled: true },
    required_pull_request_reviews: { required_approving_review_count: 1, dismiss_stale_reviews: true },
  });
  await gh.setUpTrainRules(gh.client("gho_user", { request: { fetch } }), repo, "train");
  expect(writes(requests)[0]?.body).toEqual({
    required_status_checks: { strict: true, checks: [{ context: "Main is green", app_id: 15_368 }, { context: "train" }] },
    enforce_admins: true,
    required_pull_request_reviews: { required_approving_review_count: 1, dismiss_stale_reviews: true },
    restrictions: null,
  });
});
