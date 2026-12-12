import type { ChildProcess } from 'node:child_process';
import type { Page } from 'playwright-core';

// What a review-site page and its server saw, for a first draw that never comes: it fails only on loaded CI runs
// (#3689, #3698). Each line carries its time since the watch began.
export const pageSeen = (page: Page, server?: ChildProcess) => {
  const start = Date.now();
  const seen: string[] = [];
  const note = (line: string) => {
    seen.push(`${Date.now() - start}ms ${line}`);
  };
  server?.stderr?.on('data', chunk => note(`server stderr: ${String(chunk).trim()}`));
  server?.on('exit', (code, signal) => note(`server exited: ${code ?? signal}`));
  page.on('pageerror', error => note(`page error: ${error.message}`));
  page.on('console', message => {
    if (message.type() === 'error' || message.type() === 'warning') {
      note(`console ${message.type()}: ${message.text()}`);
    }
  });
  page.on('request', request => {
    if (request.url().includes('/api/pane')) {
      note(`asked: ${request.url()}`);
    }
  });
  page.on('requestfailed', request => note(`failed: ${request.url()} ${request.failure()?.errorText ?? ''}`));
  page.on('response', answer => {
    if (answer.status() >= 400 || answer.url().includes('/api/pane')) {
      note(`${answer.status()} ${answer.url()}`);
    }
  });
  page.on('domcontentloaded', () => note('domcontentloaded'));
  page.on('load', () => note('load'));
  page.on('framenavigated', frame => {
    if (frame === page.mainFrame()) {
      note(`navigated: ${frame.url()}`);
    }
  });
  // Runs a wait, and on its failure rethrows with what the page saw and the start of its body's HTML.
  return async <T>(wait: Promise<T>) => {
    try {
      return await wait;
    } catch (error) {
      const body = await page.evaluate(() => document.body?.outerHTML.slice(0, 2000) ?? 'no body').catch(() => 'no page');
      throw new Error(`${(error as Error).message}\n\nWhat the page saw:\n${seen.join('\n')}\n\nThe page:\n${body}`, { cause: error });
    }
  };
};
