// What the issue machines' GH keeps, for as long as that GH runs: `keep` returns its stop, which clears it unless a
// newer GH's took its place.
export const whileWatched = <T extends { stop: () => void }>() => {
  let current: T | undefined;
  return {
    get: () => current,
    keep: (value: T) => {
      current = value;
      return () => {
        value.stop();
        if (current === value) {
          current = undefined;
        }
      };
    },
  };
};
