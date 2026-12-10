import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { link, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { deviceSignIn, type Verification } from 'twilight-gh';

export type { Verification } from 'twilight-gh';

const configDir = () => path.join(process.env.XDG_CONFIG_HOME || path.join(homedir(), '.config'), 'twilightfactory');

const tokenFile = () => path.join(configDir(), 'github-token');

const secretFile = () => path.join(configDir(), 'review-secret');

export const appConfigFile = () => path.join(configDir(), 'github-app.json');

const fromGh = async (): Promise<string | undefined> => {
  try {
    // biome-ignore lint/plugin: reads gh's local login; no API call (#1397).
    return (await promisify(execFile)('gh', ['auth', 'token'])).stdout.trim() || undefined;
  } catch {
    return undefined;
  }
};

const fromFile = async (): Promise<string | undefined> => {
  try {
    return (await readFile(tokenFile(), 'utf8')).trim() || undefined;
  } catch {
    return undefined;
  }
};

const signIn = async (clientId: string, onVerification: (verification: Verification) => void): Promise<string> => {
  const token = await deviceSignIn(clientId, onVerification);
  await mkdir(path.dirname(tokenFile()), { recursive: true, mode: 0o700 });
  await writeFile(tokenFile(), `${token}\n`, { mode: 0o600 });
  return token;
};

export class NoClientIdError extends Error {
  constructor() {
    super('no GitHub token: sign-in needs TF_GITHUB_CLIENT_ID (or set GH_TOKEN, or run gh auth login)');
  }
}

let pendingSignIn: Promise<string> | undefined;

// Environment, then gh's login, then a token tf saved, then GitHub's device flow sign-in.
export const githubToken = async (onVerification: (verification: Verification) => void): Promise<string> => {
  const found = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || (await fromGh()) || (await fromFile());
  if (found) {
    return found;
  }
  const clientId = process.env.TF_GITHUB_CLIENT_ID;
  if (!clientId) {
    throw new NoClientIdError();
  }
  pendingSignIn ??= signIn(clientId, onVerification).finally(() => {
    pendingSignIn = undefined;
  });
  return pendingSignIn;
};

// Made once and kept, so the review site's key outlives loop restarts and token changes (#2578). Written whole beside
// it and linked in, so a reader never sees it half written, and two loops that start at once agree on the first link.
export const reviewSecret = async (): Promise<string> => {
  const kept = await readFile(secretFile(), 'utf8').catch(() => '');
  if (kept.trim()) {
    return kept.trim();
  }
  await mkdir(configDir(), { recursive: true, mode: 0o700 });
  const draft = `${secretFile()}.${process.pid}.${randomBytes(4).toString('hex')}`;
  await writeFile(draft, `${randomBytes(32).toString('hex')}\n`, { mode: 0o600 });
  await link(draft, secretFile()).catch(() => undefined);
  await rm(draft, { force: true });
  return (await readFile(secretFile(), 'utf8')).trim();
};
