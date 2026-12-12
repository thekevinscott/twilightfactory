import { createHash } from 'node:crypto';
import type { RequestListener, Server } from 'node:http';

// Not an ESM import, which loads undici and slows the loop's start (#3659).
const { createServer } = process.getBuiltinModule('node:http');

export const LOOP_HOST = '127.0.0.1';
const FIRST_LOOP_PORT = 20_000;
const LOOP_PORTS = 10_000;

// From the socket's path, so whoever finds the socket finds the port, and each runtime dir has its own.
export const portFor = (socket: string) => FIRST_LOOP_PORT + (createHash('sha256').update(socket).digest().readUInt32BE(0) % LOOP_PORTS);

// Binds the loop's port, trying again while another process holds it, such as the loop this one took over from.
// `shared` lets a test harness's loops hold it together on Linux, so a new loop answers before the old one lets go (#2415).
export const listenPort = (port: number, handler: RequestListener, retryMs: number, shared = false) => {
  let server: Server | undefined;
  let retry: NodeJS.Timeout | undefined;
  let closed = false;
  const bind = () => {
    const next = createServer(handler);
    server = next;
    next.once('error', () => {
      if (!closed) {
        retry = setTimeout(bind, retryMs).unref();
      }
    });
    next.listen({ port, host: LOOP_HOST, reusePort: shared && process.platform === 'linux' });
  };
  bind();
  return {
    close: () => {
      closed = true;
      clearTimeout(retry);
      server?.close();
    },
  };
};
