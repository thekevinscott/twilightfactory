import { Octokit } from "@octokit/rest";

type Options = ConstructorParameters<typeof Octokit>[0];

const noop = () => undefined;

// Octokit's request log goes to console.error (every 304 counts as an error), which prints over Pi's UI.
// Callers get the errors as rejections, so nothing is lost.
export const silent: NonNullable<NonNullable<Options>["log"]> = { debug: noop, info: noop, warn: noop, error: noop };

export const client = (token: string, options: Options = {}): Octokit =>
  new Octokit({ log: silent, auth: token, ...options });
