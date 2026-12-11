// Runs `each` over `items` a few at a time and keeps their order, so a read over hundreds of git spawns or files
// neither runs them one by one nor all at once.
export const inBatches = async <In, Out>(items: In[], each: (item: In) => Promise<Out>, size = 8) => {
  const out: Out[] = [];
  for (let at = 0; at < items.length; at += size) {
    out.push(...(await Promise.all(items.slice(at, at + size).map(each))));
  }
  return out;
};
