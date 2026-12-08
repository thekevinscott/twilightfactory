export const waterfall = async <T>(
  models: readonly string[],
  start: (model: string) => Promise<T>,
  _cannotRun: (error: unknown) => boolean,
): Promise<{ model: string; result: T }> => {
  const [model = ""] = models;
  return { model, result: await start(model) };
};
