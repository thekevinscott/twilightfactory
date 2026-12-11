// Days run midnight to midnight in the machine's own time zone, not UTC (#3206).
export const localDay = (at: Date | number | string) => {
  const date = new Date(at);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
};

export const daysAgo = (back: number) => {
  const date = new Date();
  date.setDate(date.getDate() - back);
  return localDay(date);
};

export const weekAgo = () => daysAgo(6);
