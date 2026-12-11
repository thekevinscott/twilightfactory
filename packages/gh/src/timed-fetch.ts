export type Fetch = typeof globalThis.fetch;

const NO_BODY = new Set([101, 204, 205, 304]);

const timedOut = (signal: AbortSignal) =>
  new Promise<never>((_, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
    }
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });

// The whole answer, read before `signal` aborts.
const readWithin = async (fetch: Fetch, input: Parameters<Fetch>[0], init: RequestInit, signal: AbortSignal) => {
  const response = await Promise.race([fetch(input, { ...init, signal }), timedOut(signal)]);
  try {
    const body = NO_BODY.has(response.status) ? null : await Promise.race([response.arrayBuffer(), timedOut(signal)]);
    const answer = new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
    Object.defineProperty(answer, 'url', { value: response.url });
    return answer;
  } catch (error) {
    response.body?.cancel().catch(() => undefined);
    throw error;
  }
};

// GitHub sometimes stalls an answer, before its headers or mid-body, and undici waits five minutes for each (#836). So
// each try gets `ms` for the whole answer, and a read that stalls is asked once more; a write is never sent twice.
// Every try also ends once `spent` aborts, so stalls in a row can't add up past the caller's wait (#838).
export const timed =
  (fetch: Fetch, ms: number, spent?: AbortSignal): Fetch =>
  async (input, init = {}) => {
    spent?.throwIfAborted();
    const tryOnce = (deadline: AbortSignal) =>
      readWithin(fetch, input, init, AbortSignal.any([deadline, ...(spent ? [spent] : []), ...(init.signal ? [init.signal] : [])]));
    const first = AbortSignal.timeout(ms);
    const retry = (init.method ?? 'GET').toUpperCase() === 'GET';
    return tryOnce(first).catch((error: unknown) => {
      if (!(retry && first.aborted) || init.signal?.aborted || spent?.aborted) {
        throw error;
      }
      return tryOnce(AbortSignal.timeout(ms));
    });
  };
