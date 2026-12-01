import { expect, test } from "vitest";
import * as gh from "../src/index.js";

const limited = (reset: number) => {
  const calls: string[] = [];
  const fetch = async (url: string) => {
    calls.push(url);
    return Response.json(
      { message: "API rate limit exceeded for user ID 1." },
      { status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(reset) } },
    );
  };
  return { calls, fetch };
};

const ok = () => {
  const calls: string[] = [];
  const fetch = async (url: string) => {
    calls.push(url);
    return Response.json({});
  };
  return { calls, fetch };
};

test("a rate limit pauses every client of that token until the reset, without calling GitHub", async () => {
  const reset = Math.ceil(Date.now() / 1000) + 600;
  const github = limited(reset);
  await expect(gh.client("token-paused", { request: { fetch: github.fetch } }).request("GET /a")).rejects.toMatchObject({
    name: "RateLimitError",
    reset: new Date(reset * 1000),
  });
  await expect(gh.client("token-paused", { request: { fetch: github.fetch } }).request("GET /b")).rejects.toMatchObject({
    name: "RateLimitError",
  });
  expect(github.calls).toEqual(["https://api.github.com/a"]);
});

test("a rate limit on one token does not pause another", async () => {
  const reset = Math.ceil(Date.now() / 1000) + 600;
  await expect(gh.client("token-one", { request: { fetch: limited(reset).fetch } }).request("GET /a")).rejects.toMatchObject({
    name: "RateLimitError",
  });
  const other = ok();
  await gh.client("token-two", { request: { fetch: other.fetch } }).request("GET /a");
  expect(other.calls).toEqual(["https://api.github.com/a"]);
});

test("calls go through again once the reset has passed", async () => {
  const reset = Math.ceil(Date.now() / 1000) - 5;
  await expect(gh.client("token-reset", { request: { fetch: limited(reset).fetch } }).request("GET /a")).rejects.toMatchObject({
    name: "RateLimitError",
  });
  const after = ok();
  await gh.client("token-reset", { request: { fetch: after.fetch } }).request("GET /a");
  expect(after.calls).toEqual(["https://api.github.com/a"]);
});
