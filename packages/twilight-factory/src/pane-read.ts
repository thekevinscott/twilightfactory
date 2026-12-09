const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

// A part that fails answers its error, so the rest still draws.
const part = (from: (() => Promise<unknown>) | undefined) => from?.().catch((error: unknown) => ({ error: message(error) }));

// The mod pane's snapshot in one read, so the review site's browser copy draws from the mod's own reads (#2102).
export const paneRead = (state: (url: URL) => Promise<object>, settings?: () => Promise<object>, agents?: () => Promise<object[]>) => async (url: URL) => {
  const [snapshot, listed, scheduled] = await Promise.all([part(() => state(url)), part(settings), part(agents)]);
  return { state: snapshot, settings: listed, agents: scheduled };
};
