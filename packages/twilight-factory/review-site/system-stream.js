// The system tab's reads: one answer from /api/system, then each change from the loop's one stream, `/api/machines`, with no poll (#2536, #2701).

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

export const followSystem = onChange => {
  const changes = new EventSource('/api/machines');
  changes.addEventListener('message', event => {
    const { system } = JSON.parse(event.data);
    if (system) {
      onChange(system);
    }
  });
  changes.addEventListener('error', () => {
    if (changes.readyState === EventSource.CLOSED) {
      setTimeout(() => followSystem(onChange), RETRY_MS);
    }
  });
};
