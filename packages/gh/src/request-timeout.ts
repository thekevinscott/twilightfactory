export class RequestTimeoutError extends Error {
  override name = "RequestTimeoutError";
  constructor(method: string, url: string, ms: number) {
    super(`GitHub took over ${ms / 1000}s to answer ${method} ${url.replace(/^https?:\/\/[^/]+/, "")}`);
  }
}
