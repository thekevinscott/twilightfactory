// Whether anything in the process is reading GitHub: a request in flight, or a GH whose watches have not all answered
// their first poll or whose events are still being handled. A caller hears each end, so it can tell when all is quiet (#3681).
let inFlight = 0;
const listeners = new Set<() => void>();

export const ended = () => {
  for (const listener of listeners) {
    listener();
  }
};

export const sending = async <T>(send: () => T | Promise<T>): Promise<T> => {
  inFlight += 1;
  try {
    return await send();
  } finally {
    inFlight -= 1;
    ended();
  }
};

const sources = new Set<() => boolean | 'stopped'>();

// A source that answers 'stopped' is dropped.
export const trackBusy = (busy: () => boolean | 'stopped') => {
  sources.add(busy);
};

export const readingGitHub = () => {
  for (const busy of sources) {
    const answer = busy();
    if (answer === 'stopped') {
      sources.delete(busy);
    } else if (answer) {
      return true;
    }
  }
  return inFlight > 0;
};

export const onReadEnd = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
