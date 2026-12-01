import * as gh from "twilight-gh";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { ReleaseCandidate } from "twilight-gh";

const NOT_SHIPPED = [/^tests\//, /^docs\//, /^\.github\//, /\.md$/];

// Kevin hasn't settled what warrants a release (#179); this is the one place to change it.
export const warrantsRelease = (candidate: ReleaseCandidate): boolean =>
  candidate.since === null || candidate.since.files.some(file => NOT_SHIPPED.every(pattern => !pattern.test(file)));

export const isDue = (candidate: ReleaseCandidate | null | Error | undefined): candidate is ReleaseCandidate =>
  candidate !== null && candidate !== undefined && !(candidate instanceof Error) && warrantsRelease(candidate);

// Date first so tags sort by time; the short sha keeps two releases on one day apart.
export const releaseTag = (sha: string, now = new Date()) => `v${now.toISOString().slice(0, 10).replaceAll("-", ".")}-${sha.slice(0, 7)}`;

const notDue = (candidate: ReleaseCandidate | null | Error | undefined) => {
  if (candidate instanceof Error) { return `couldn't check: ${candidate.message}`; }
  if (candidate === undefined) { return "still checking"; }
  if (candidate === null) { return "main is not green"; }
  return "nothing to ship since the last release";
};

export const confirmRelease = async (
  ctx: ExtensionContext,
  candidate: ReleaseCandidate | null | Error | undefined,
  create: (tag: string, sha: string) => Promise<string>,
) => {
  if (!isDue(candidate)) {
    ctx.ui.notify(`tf: no release: ${notDue(candidate)}`, candidate instanceof Error ? "warning" : "info");
    return;
  }
  const tag = releaseTag(candidate.sha);
  const since = candidate.since === null ? "first release" : `${candidate.since.commits} commits since ${candidate.since.tag}`;
  const ok = await ctx.ui.confirm(`Release ${candidate.sha.slice(0, 7)} as ${tag}?`, `${since}, up to the last green commit.`);
  if (!ok) { return; }
  try {
    const url = await create(tag, candidate.sha);
    ctx.ui.notify(`tf: released ${tag} ${url}`, "info");
  } catch (error) {
    ctx.ui.notify(`tf: couldn't release ${tag}: ${error instanceof Error ? error.message : String(error)}`, "warning");
  }
};

// Holds the last check: null while main is not green. An Error is shown only when the button is pressed; the pane is told whether a release is due.
export const releaseCheck = (report: (due: boolean) => void) => {
  let candidate: ReleaseCandidate | null | Error | undefined;
  return {
    check: async (token: string, repo: string) => {
      try {
        candidate = await gh.releaseCandidate(gh.client(token), repo);
      } catch (error) {
        candidate = error instanceof Error ? error : new Error(String(error));
      }
      report(isDue(candidate));
    },
    confirm: (ctx: ExtensionContext, create: (tag: string, sha: string) => Promise<string>) =>
      confirmRelease(ctx, candidate, create),
  };
};
