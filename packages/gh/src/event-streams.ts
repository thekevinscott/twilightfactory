import type { Octokit } from "@octokit/rest";
import type { Detail } from "./pull-request-watchers.js";
import { PER_PAGE } from "./pull-request-watchers.js";

// GitHub Event Streams (preview): one subscription per pull request, no repository-wide stream.
// https://docs.github.com/integrations/how-tos/using-github-event-streams
const STATE = "com.github.pull_request.state.changed.v1";
const HEAD = "com.github.pull_request.head.changed.v1";
const CONFLICT = "com.github.pull_request.merge_conflict.v1";

export interface StreamedPullRequest extends Detail {
  state: string;
  merged: boolean;
}

// The webhook action a streamed event stands for. A state change says only that something changed, so it is read
// from the pull request: closed, or else reopened (which also covers ready for review and back to draft).
const actionOf = (type: string, pull: StreamedPullRequest) => {
  if (type === STATE) { return pull.state === "closed" ? "closed" : "reopened"; }
  return "synchronize";
};

interface Message {
  event?: string;
  data: string;
}

// One server-sent event; heartbeats (comment lines) carry no data.
const parse = (block: string): Message => {
  const message: Message = { data: "" };
  for (const line of block.split("\n")) {
    const [field = "", ...rest] = line.split(":");
    const value = rest.join(":").replace(/^ /, "");
    if (field === "event") { message.event = value; }
    if (field === "data") { message.data += value; }
  }
  return message;
};

const messages = async function* messages(body: ReadableStream<Uint8Array>): AsyncGenerator<Message> {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true }).replaceAll("\r\n", "\n");
    for (let end = buffer.indexOf("\n\n"); end !== -1; end = buffer.indexOf("\n\n")) {
      const message = parse(buffer.slice(0, end));
      buffer = buffer.slice(end + 2);
      if (message.data !== "") { yield message; }
    }
  }
};

const status = (error: unknown) => (error as { status?: number }).status;

export interface EventStreamsOptions {
  github: Octokit;
  repo: string;
  // Ms between reads of the open pull requests, for ones opened since and streams that ended.
  interval: number;
  deliver: (action: string, pull: StreamedPullRequest) => void;
}

// A stream per open pull request, kept by `refresh`. Streams are best effort: the polls catch whatever they miss, so
// their failures are dropped. A 403 or 404 (the account is not in the preview, or the token is an app's) ends
// streaming; another refusal ends it for that pull request, as asking again each refresh costs rate limit (#1139).
export const eventStreams = ({ github, repo, interval, deliver }: EventStreamsOptions) => {
  const [owner = "", name = ""] = repo.split("/");
  const open = new Map<number, AbortController>();
  // Pull requests whose stream is connected, so events for them arrive without a poll.
  const flowing = new Set<number>();
  const refusedPulls = new Set<number>();
  let refused = false;
  let timer: NodeJS.Timeout | undefined;

  const stopAll = () => {
    clearTimeout(timer);
    timer = undefined;
    for (const controller of open.values()) { controller.abort(); }
    open.clear();
    flowing.clear();
  };

  const listen = async (number: number, signal: AbortSignal) => {
    const { data: subscription } = await github.request("POST /event-subscriptions", {
      resource_url: `https://github.com/${repo}/pull/${number}`,
      event_types: [STATE, HEAD, CONFLICT],
    });
    const { data: body } = await github.request({
      method: "GET",
      url: (subscription as { events_url: string }).events_url,
      headers: { accept: "text/event-stream" },
      request: { parseSuccessResponseBody: false, signal },
    });
    flowing.add(number);
    for await (const { event, data } of messages(body as ReadableStream<Uint8Array>)) {
      if (event === "github.stream.end") { return; }
      const { type, data: payload } = JSON.parse(data) as { type: string; data: { api_url: string } };
      const { data: pull } = await github.request({ method: "GET", url: payload.api_url, request: { signal } });
      deliver(actionOf(type, pull as StreamedPullRequest), pull as StreamedPullRequest);
    }
  };

  const start = (number: number) => {
    const controller = new AbortController();
    open.set(number, controller);
    void listen(number, controller.signal)
      .catch((error: unknown) => {
        const code = status(error) ?? 0;
        if (code === 403 || code === 404) {
          refused = true;
          stopAll();
        } else if (code >= 400 && code < 500) {
          refusedPulls.add(number);
        }
      })
      .finally(() => {
        if (open.get(number) === controller) {
          open.delete(number);
          flowing.delete(number);
        }
      });
  };

  // Streams each open pull request not streamed yet and ends the streams of closed ones.
  const refresh = async () => {
    const { data } = await github.request("GET /repos/{owner}/{repo}/pulls", { owner, repo: name, state: "open", per_page: PER_PAGE });
    const numbers = new Set(data.map(pull => pull.number));
    for (const [number, controller] of open) {
      if (numbers.has(number)) { continue; }
      controller.abort();
      open.delete(number);
      flowing.delete(number);
    }
    for (const number of numbers) {
      if (!(refused || open.has(number) || refusedPulls.has(number))) { start(number); }
    }
  };

  const schedule = (wait: number) => {
    timer = setTimeout(() => {
      void refresh().catch(() => undefined).finally(() => {
        if (timer !== undefined && !refused) { schedule(interval); }
      });
    }, wait);
  };

  return {
    // Refreshes at once, then every interval, until `stop`. Does nothing while already started.
    start: () => {
      if (timer === undefined && !refused) { schedule(0); }
    },
    stop: stopAll,
    flowing: (number: number) => flowing.has(number),
  };
};
