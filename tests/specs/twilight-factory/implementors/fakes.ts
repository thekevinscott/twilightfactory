import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as gh from 'twilight-gh';

export const repo = 'owner/name';

export interface Request {
  method: string;
  url: string;
  body: Record<string, unknown> | undefined;
}

// Answers every request from `answer`, or with an empty object, and records it. A Response answer goes back as it is.
export const fakeGitHub = (answer: (request: Request) => unknown = () => ({})) => {
  const requests: Request[] = [];
  const fetch = async (url: string, init: { method?: string; body?: string }) => {
    const request = { method: init.method ?? 'GET', url, body: init.body ? JSON.parse(init.body) : undefined };
    requests.push(request);
    const answered = answer(request);
    if (answered instanceof Response) { return answered; }
    return Response.json(answered ?? {}, { status: request.method === 'GET' ? 200 : 201 });
  };
  return { github: gh.client('token', { request: { fetch } }, { paced: false }), requests };
};

export const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

// A checkout whose origin is a local bare repo, so fetch and push work without a network.
export const checkout = () => {
  const origin = mkdtempSync(path.join(tmpdir(), 'tf-origin-'));
  git(origin, 'init', '-q', '--bare', '-b', 'main');
  const cwd = mkdtempSync(path.join(tmpdir(), 'tf-checkout-'));
  git(cwd, 'init', '-q', '-b', 'main');
  // tf's own rebases and commits need an identity, which the test container has none of.
  git(cwd, 'config', 'user.name', 'tf');
  git(cwd, 'config', 'user.email', 'tf@example.com');
  git(cwd, 'commit', '-q', '--allow-empty', '-m', 'init');
  git(cwd, 'remote', 'add', 'origin', origin);
  git(cwd, 'push', '-q', 'origin', 'main');
  return { cwd, origin };
};

// #1189: a draft follows the branch's diff, so the approval line comes with a real machine change.
export const changeMachine = (dir: string) => {
  const file = path.join(dir, 'packages/state-machines/agent/src/agent.ts');
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, 'export const state = "REVIEW";\n');
  git(dir, 'add', '.');
};

// #1436: a branch with no diff from main fixes nothing, so a commit that should open a fix PR changes a file.
let changes = 0;
export const commitChange = (dir: string, ...message: string[]) => {
  changes += 1;
  writeFileSync(path.join(dir, `change-${changes}.txt`), `${changes}\n`);
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', ...message);
};
