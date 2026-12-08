import { type ChildProcess, spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';

// #1482: the review site updates by itself. A new review file reaches the open page over Vite's HMR socket, and the
// page reloads its list on that event.

const serve = (cwd: string, env: Record<string, string | undefined>) => {
  const child: ChildProcess = spawn(cli[0], [...cli.slice(1), 'review-server'], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  onTestFinished(() => { child.kill('SIGKILL'); });
  return new Promise<string>((resolve, reject) => {
    let out = '';
    child.stdout?.on('data', chunk => {
      out += String(chunk);
      if (out.includes('\n')) { resolve(out.split('\n')[0] ?? ''); }
    });
    child.on('exit', code => reject(new Error(`review-server exited ${code} before printing a URL`)));
  });
};

// Connects as the page's Vite client does, and resolves with each custom event it is sent.
const hmr = async (url: string) => {
  const client = await (await fetch(`${url}@vite/client`)).text();
  const token = /const wsToken = "(?<token>[^"]*)"/.exec(client)?.groups?.token ?? '';
  const socket = new WebSocket(`${url.replace(/^http/, 'ws')}?token=${token}`, 'vite-hmr');
  onTestFinished(() => { socket.close(); });
  const events: string[] = [];
  const waiting = new Set<() => void>();
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener('error', () => reject(new Error('the HMR socket failed')));
    socket.addEventListener('message', ({ data }) => {
      const sent = JSON.parse(String(data)) as { type: string; event?: string };
      if (sent.type === 'connected') { resolve(); }
      if (sent.type === 'custom' && sent.event) { events.push(sent.event); }
      for (const wake of waiting) { wake(); }
    });
  });
  return {
    next: (event: string, ms: number) =>
      new Promise<boolean>(resolve => {
        const check = () => {
          if (!events.includes(event)) { return; }
          waiting.delete(check);
          resolve(true);
        };
        waiting.add(check);
        setTimeout(() => { waiting.delete(check); resolve(false); }, ms);
      }),
  };
};

test("With the review site open, adding a review file pushes it to the page, which reloads its list", async () => {
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), `[review.server]\nport = ${45_000 + Math.floor(Math.random() * 5000)}\n`);
  const { log } = await proxyRequests();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('review/review-files', log), GH_TOKEN: 'gho_review' });
  const url = await serve(cwd, env);

  // The page's script listens on its hot context for the event.
  const page = await (await fetch(url)).text();
  const script = /"(?<src>[^"]*html-proxy[^"]*)"/.exec(page)?.groups?.src?.replaceAll('&amp;', '&');
  const module = await (await fetch(new URL(script ?? '/index.html?html-proxy&index=0.js', url))).text();
  expect(module).toContain('createHotContext');
  expect(module).toContain('tf:reviews');

  const socket = await hmr(url);
  const dir = path.join(cwd, '.tf', 'review', 'ffff');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'comment.toml'), 'target = "pr"\nlevel = 3\ncomment = "Shows by itself."\n');

  expect(await socket.next('tf:reviews', 15_000)).toBe(true);
  const rows = (await (await fetch(`${url}api/reviews`)).json()) as { hash: string }[];
  expect(rows.map(({ hash }) => hash)).toEqual(['ffff']);
}, 45_000);
