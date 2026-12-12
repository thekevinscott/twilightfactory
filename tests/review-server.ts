import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Browser } from 'playwright-core';

// Port 0 takes a port the system has free, so specs in parallel never draw one already taken (#2511).
export const freeReviewPort = (cwd: string) => writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');

const start = (cwd: string, env: NodeJS.ProcessEnv) => {
  const child = spawn(cli[0], [...cli.slice(1), 'review-server'], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const url = new Promise<string>((resolve, reject) => {
    let out = '';
    let err = '';
    child.stdout.on('data', chunk => {
      out += String(chunk);
      if (out.includes('\n')) {
        resolve(out.split('\n')[0] ?? '');
      }
    });
    child.stderr.on('data', chunk => {
      err += String(chunk);
    });
    child.on('exit', code => reject(new Error(`review-server exited ${code} before printing a URL:\n${err}`)));
  });
  return { child, url };
};

// Starts `tf review-server` in `cwd` and resolves the URL it prints. It lives until the test ends, or until the file ends
// when started from a beforeAll, so a file's tests can share one (#3655). A server that exits first fails with its
// stderr, so the cause shows in the run's log.
export const serveReview = (cwd: string, env: NodeJS.ProcessEnv = process.env) => {
  const { child, url } = start(cwd, env);
  whenDone(() => {
    child.kill('SIGKILL');
  });
  return url;
};

// Loads the review site once on a throwaway server, so Vite's shared cache of prebuilt libraries is built before a
// budget is timed. Run alone, a budget spec otherwise paid for that build, and passed only after other specs (#3531).
export const warmReviewSite = async (browser: Browser) => {
  const cwd = gitRepo();
  freeReviewPort(cwd);
  const { child, url } = start(cwd, process.env);
  try {
    const page = await browser.newPage();
    try {
      // The second load reads the libraries the first one had built.
      await page.goto(await url, { waitUntil: 'load' });
      await page.goto(await url, { waitUntil: 'load' });
    } finally {
      await page.close();
    }
  } finally {
    child.kill('SIGKILL');
  }
};
