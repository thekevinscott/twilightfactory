import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import * as gh from "../src/index.js";

const token = (name: string) => `${name}-${randomUUID()}`;

const stalled = () => {
  const signals: AbortSignal[] = [];
  const fetch = (_url: string, init: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      const signal = init.signal as AbortSignal;
      signals.push(signal);
      signal.addEventListener("abort", () => reject(signal.reason));
    });
  return { signals, fetch };
};

test("a request on a client with a timeout gives up with a RequestTimeoutError and aborts the fetch", async () => {
  const github = stalled();
  const started = Date.now();
  await expect(
    gh.client(token("timeout"), { request: { fetch: github.fetch } }, { paced: false, timeout: 50 }).request("GET /a"),
  ).rejects.toMatchObject({ name: "RequestTimeoutError", message: expect.stringContaining("GET /a") });
  expect(Date.now() - started).toBeLessThan(1000);
  expect(github.signals.map(signal => signal.aborted)).toEqual([true]);
});

test("a client with a timeout fails a secondary rate limit at once instead of waiting to retry it", async () => {
  const calls: string[] = [];
  const fetch = async (url: string) => {
    calls.push(url);
    return Response.json(
      { message: "You have exceeded a secondary rate limit. Please wait a few minutes before you try again." },
      { status: 403, headers: { "retry-after": "60" } },
    );
  };
  const started = Date.now();
  await expect(
    gh.client(token("secondary"), { request: { fetch } }, { paced: false, timeout: 5000 }).request("GET /a"),
  ).rejects.toMatchObject({ status: 403 });
  expect(Date.now() - started).toBeLessThan(1000);
  expect(calls).toEqual(["https://api.github.com/a"]);
});
