import { spawn } from 'node:child_process';
import type { IncomingMessage } from 'node:http';

export interface ChatAsk {
  message: string;
  session?: string;
  review?: Record<string, unknown>;
}

const readBody = (req: IncomingMessage) =>
  new Promise<string>((resolve, reject) => {
    let body = '';
    req.on('data', chunk => {
      body += String(chunk);
    });
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });

export const chatAsk = async (req: IncomingMessage): Promise<ChatAsk> => {
  const parsed: unknown = JSON.parse(await readBody(req));
  if (typeof parsed !== 'object' || parsed === null || typeof (parsed as ChatAsk).message !== 'string') {
    throw new Error('no message');
  }
  return parsed as ChatAsk;
};

const prompt = ({ message, review }: ChatAsk) =>
  review === undefined
    ? message
    : `Kevin is on tf's review page, looking at this review file (.tf/review/${String(review.hash)}/comment.toml):\n${JSON.stringify(review, null, 2)}\n\n${message}`;

// Claude Code in the checkout, read-only, resumed by the session the page keeps, so one chat runs across cards (#1628).
export const chat = (checkout: string, ask: ChatAsk) =>
  new Promise<{ reply: string; session?: string }>((resolve, reject) => {
    const resume = typeof ask.session === 'string' && ask.session !== '' ? ['--resume', ask.session] : [];
    const child = spawn('claude', ['-p', '--output-format', 'json', ...resume, '--allowedTools', 'Read', 'Grep', 'Glob'], {
      cwd: checkout,
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    let out = '';
    child.stdout.on('data', chunk => {
      out += String(chunk);
    });
    child.on('error', reject);
    child.on('close', () => {
      try {
        const answer = JSON.parse(out) as { result?: unknown; session_id?: unknown };
        resolve({ reply: String(answer.result ?? ''), session: typeof answer.session_id === 'string' ? answer.session_id : undefined });
      } catch (error) {
        reject(error);
      }
    });
    child.stdin.end(prompt(ask));
  });
