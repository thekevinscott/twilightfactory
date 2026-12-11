// A browser shuts an EventSource for good on the 503 the review server answers while tf's loop restarts (#2265).
const RETRY_MS = 3000;

export const readSystem = async () => {
  const answer = await fetch('/api/system');
  const body = await answer.json();
  if (!answer.ok) {
    throw new Error(body.error ?? `the system view answered ${answer.status}`);
  }
  return body;
};

// The loop's stream sends each change, with no poll (#2536).
export const followSystem = draw => {
  const follow = () => {
    const changes = new EventSource('/api/system/stream');
    changes.addEventListener('message', event => draw(JSON.parse(event.data)));
    changes.addEventListener('error', () => {
      if (changes.readyState === EventSource.CLOSED) {
        setTimeout(follow, RETRY_MS);
      }
    });
  };
  follow();
};
