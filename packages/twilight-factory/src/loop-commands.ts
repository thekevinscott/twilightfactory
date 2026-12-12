import { loopAgents, loopIssues, loopPane, loopSettings, loopSnapshot } from './loop-asks.js';
import { askLoop } from './loop-socket.js';
import { githubRepo } from './github-repo.js';

// The read commands the mod and agents run most, shared by commander's actions and the fast path that skips it (#3679).

const print = (body: unknown, indent?: number) => {
  process.stdout.write(`${JSON.stringify(body, null, indent)}\n`);
};

export const printState = async (session?: string) => print(await loopSnapshot(process.cwd(), session), 2);

export const printPane = async (session?: string) => print(await loopPane(process.cwd(), session), 2);

export const printIssues = async (query: { state: string; search?: string }) => print(await loopIssues(process.cwd(), query), 2);

export const printSettings = async () => print(await loopSettings(process.cwd()));

export const printAgents = async () => print(await loopAgents(process.cwd()));

export const printActive = async () => print((await askLoop(await githubRepo(process.cwd()), 'GET', '/active')).body);

export const askWrite = async (action: string, session: string) => {
  const repo = await githubRepo(process.cwd());
  const answer = await askLoop(repo, 'POST', `/write/${action}?session=${encodeURIComponent(session)}`).catch(() => undefined);
  // Exit 2: no loop answers, as before a session has started one. The mod writes then, as it did before the loop judged.
  if (!answer) {
    process.stderr.write(`tf: no loop answers for ${repo}\n`);
    process.exitCode = 2;
    return;
  }
  const { status, body } = answer;
  if (status === 200) {
    return;
  }
  process.stderr.write(body.readOnly ? `tf: read-only: session ${body.session} is active\n` : `tf: ${body.error}\n`);
  process.exitCode = 1;
};

type Quick = () => Promise<unknown>;

const jsonCommand = (name: string | undefined, rest: string[]): Quick | undefined => {
  if (rest[0] !== '--json') {
    return undefined;
  }
  const alone = rest.length === 1;
  const session = rest.length === 3 && rest[1] === '--session' ? rest[2] : undefined;
  if (name === 'state' || name === 'pane') {
    const printer = name === 'state' ? printState : printPane;
    return alone || session ? () => printer(session) : undefined;
  }
  const plain: Record<string, Quick> = { settings: printSettings, agents: printAgents, active: printActive };
  return alone && name ? plain[name] : undefined;
};

const writeCommand = ([action, flag, pid, ...extra]: string[]): Quick | undefined =>
  extra.length === 0 && flag === '--session' && action && !action.startsWith('-') && pid ? () => askWrite(action, pid) : undefined;

// The command for these arguments when they take one of the shapes the mod and agents send, else undefined, so
// commander parses the rest, help and errors included.
export const quickCommand = ([name, ...rest]: string[]): Quick | undefined => {
  if (name === 'issue') {
    return rest.length === 2 && rest[0] === 'list' && rest[1] === '--json' ? () => printIssues({ state: 'open' }) : undefined;
  }
  if (name === 'write') {
    return writeCommand(rest);
  }
  return jsonCommand(name, rest);
};
