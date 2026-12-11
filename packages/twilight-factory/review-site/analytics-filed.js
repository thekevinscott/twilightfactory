const pad = value => String(value).padStart(2, '0');
const localDay = at => `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
export const localTime = start => {
  const at = new Date(start);
  return `${localDay(at)} ${pad(at.getHours())}:${pad(at.getMinutes())}`;
};

// Issues filed per bucket, counted for each source that filed them (#3246).
export const filedSeries = (filed, starts) => {
  const sources = [...new Set(filed.map(({ source }) => source))].sort();
  const counts = sources.map(() => starts.map(() => 0));
  for (const { at, source } of filed) {
    const index = starts.findLastIndex(start => start <= Date.parse(at));
    if (index >= 0) {
      counts[sources.indexOf(source)][index] += 1;
    }
  }
  return sources.map((source, index) => ({ source, totals: counts[index] }));
};

export const filedLabel = (zoom, bySource, starts) => {
  const points = starts.flatMap((start, index) =>
    bySource.flatMap(({ source, totals }) => (totals[index] === 0 ? [] : [`${localTime(start)} ${source} ${totals[index]}`])),
  );
  return `filed per ${zoom}: ${points.length > 0 ? points.join(', ') : 'none'}`;
};

export const colour = (index, count) => `hsl(${Math.round((360 * index) / Math.max(1, count))} 60% 55%)`;
