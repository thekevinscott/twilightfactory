/**
 * The review server's default port, derived from the checkout, stays out of the ports Linux hands to outgoing
 * connections. On a loaded train runner one of those connections held it, the server exited before it printed a URL, and
 * the pane read "starting the review site…" until the spec timed out (#2442).
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, onTestFinished, test } from 'vitest';

const cli = fileURLToPath(new URL('../../../../packages/twilight-factory/dist/cli.js', import.meta.url));

const firstLine = (cwd: string) => {
  const child: ChildProcess = spawn('node', [cli, 'review-server'], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
  onTestFinished(() => {
    child.kill('SIGKILL');
  });
  return new Promise<string>((resolve, reject) => {
    let out = '';
    child.stdout?.on('data', chunk => {
      out += String(chunk);
      if (out.includes('\n')) {
        resolve(out.split('\n')[0] ?? '');
      }
    });
    child.on('exit', code => reject(new Error(`review-server exited ${code} before printing a URL`)));
  });
};

/**
 * With no port in the config, the URL `tf review-server` prints names a port below the kernel's range for outgoing
 * connections, so no connection can already hold it (#2442).
 */
test.skip("Without a configured port, the review server's port lies outside the kernel's range for outgoing connections", async () => {
  const [low = 0, high = 0] = readFileSync('/proc/sys/net/ipv4/ip_local_port_range', 'utf8').trim().split(/\s+/).map(Number);
  const url = await firstLine(gitRepo());
  const port = Number(new URL(url).port);
  expect(port >= low && port <= high, `port ${port} is inside ${low}-${high}`).toBe(false);
}, 20_000);
