import type { Session } from '../../test-proxy/src/index.js';

// tests/setup.ts sets this global for every spec vitest runs. Its fetch is undici's, typed here as the global one these specs pass to Octokit.
declare global {
  // biome-ignore lint/style/useVarsOnTop: `declare global` needs var to type a global.
  var proxySession: (fixture: string) => Omit<Session, 'fetch'> & { fetch: typeof fetch };
}
