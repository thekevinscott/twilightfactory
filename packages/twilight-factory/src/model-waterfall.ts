const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

// Starts on the first model in the list that can run, e.g. Codex, then Opus, then a local Qwen (#1357). `cannotRun`
// says, per provider, which errors mean the model is out of tokens or unavailable; any other error stops the fall.
// Nothing is kept between calls, so a model that recovers is tried first again on the next start.
export const waterfall = async <T>(
  models: readonly string[],
  start: (model: string) => Promise<T>,
  cannotRun: (error: unknown) => boolean,
): Promise<{ model: string; result: T }> => {
  const failures: string[] = [];
  for (const model of models) {
    try {
      return { model, result: await start(model) };
    } catch (error) {
      if (!cannotRun(error)) {
        throw error;
      }
      failures.push(reason(error));
    }
  }
  throw new Error(`no model could run: ${failures.join('; ')}`);
};
