const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

// A part that fails answers its error, so the rest still draws.
const part = (from: (() => Promise<unknown>) | undefined) => from?.().catch((error: unknown) => ({ error: message(error) }));

// The mod pane's snapshot in one read, so the review site's browser copy draws from the mod's own reads (#2102), with
// the session's live agents its rows are marked from (#2144).
export const paneRead =
  (state: (url: URL) => Promise<object>, settings?: () => Promise<object>, agents?: () => Promise<object[]>, live?: () => Promise<object[]>) =>
  async (url: URL) => {
    const [snapshot, listed, scheduled, working] = await Promise.all([part(() => state(url)), part(settings), part(agents), part(live)]);
    return { state: snapshot, settings: listed, agents: scheduled, live: working };
  };
