/**
 * How fast the review site's analytics tab gets its numbers. The tab shows nothing until the loop answers /analytics,
 * which reads four weeks of trains on main and a week of tf agents' transcripts. On a live loop with about 200 trains
 * and 1.3 GB of transcripts that answer took 21 seconds (#3327).
 */
import { execFileSync } from 'node:child_process';
import { closeSync, mkdirSync, mkdtempSync, openSync, realpathSync, writeFileSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { askLoop } from '../../packages/twilight-factory/src/active-session.ts';

// Every pane of the review site shows its first content within half a second (#2315), and this tab waits on this read.
const ANSWER_MS = 500;

const TRAINS = 200;
const RIDERS = 3;
const TRANSCRIPTS = 150;
const TURNS = 100;
// Tool results make up most of a transcript's bytes: two megabytes a transcript.
const RESULT_BYTES = 20_000;

const REPO = 'thekevinscott/twilightfactory';

const git = (cwd: string, args: string[], input?: string) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8', input }).trim();

// Trains landed on main over the last days, each a merge of a train branch that merged its riders' issue branches. A
// rider's subject names no branch, as older fix trains wrote it, so its issue comes from the branch at its tip (#3208).
const landedTrains = (cwd: string) => {
  const base = git(cwd, ['rev-parse', 'HEAD']);
  const now = Math.floor(Date.now() / 1000) - 10 * 86_400;
  let mark = 0;
  let clock = 0;
  const next = () => {
    mark += 1;
    clock += 60;
    return { mark: `:${mark}`, committer: `committer tf <tf@example.com> ${now + clock} +0000\n` };
  };
  const data = (text: string) => `data ${Buffer.byteLength(text)}\n${text}\n`;
  let stream = '';
  let main = base;
  for (let train = 1; train <= TRAINS; train += 1) {
    let line = main;
    for (let rider = 1; rider <= RIDERS; rider += 1) {
      const issue = train * 10 + rider;
      const head = next();
      const change = data(`Change ${issue}`);
      const content = data(String(issue));
      stream += `commit refs/remotes/origin/issue-${issue}\nmark ${head.mark}\n${head.committer}${change}from ${main}\nM 644 inline file-${issue}.txt\n${content}\n`;
      const merge = next();
      const subject = data(`Fix train: pull request #${issue + 5000}`);
      stream += `commit refs/heads/train\nmark ${merge.mark}\n${merge.committer}${subject}from ${line}\nmerge ${head.mark}\n\n`;
      line = merge.mark;
    }
    const landed = next();
    const subject = data(`Merge pull request #${train} from thekevinbot/train`);
    stream += `commit refs/heads/main\nmark ${landed.mark}\n${landed.committer}${subject}from ${main}\nmerge ${line}\n\n`;
    main = landed.mark;
  }
  git(cwd, ['fast-import', '--quiet', '--force'], stream);
  git(cwd, ['update-ref', 'refs/remotes/origin/main', 'refs/heads/main']);
  git(cwd, ['reset', '-q', '--hard', 'refs/heads/main']);
};

// tf agents' transcripts from this week, as Claude Code lays them out under its config folder.
const transcripts = (config: string, cwd: string) => {
  const folder = path.join(config, 'projects', realpathSync(cwd).replace(/[^a-zA-Z0-9]/g, '-'), 'session-1', 'subagents');
  mkdirSync(folder, { recursive: true });
  const at = new Date(Date.now() - 86_400_000).toISOString();
  const usage = { input_tokens: 1, output_tokens: 10, cache_read_input_tokens: 100, cache_creation_input_tokens: 1000 };
  const result = 'x'.repeat(RESULT_BYTES);
  for (let agent = 1; agent <= TRANSCRIPTS; agent += 1) {
    writeFileSync(path.join(folder, `agent-a${agent}.meta.json`), JSON.stringify({ description: `issue #${agent}` }));
    const file = openSync(path.join(folder, `agent-a${agent}.jsonl`), 'w');
    for (let turn = 1; turn <= TURNS; turn += 1) {
      const id = `msg_${agent}_${turn}`;
      writeSync(
        file,
        `${JSON.stringify({ type: 'assistant', timestamp: at, message: { id, role: 'assistant', content: [{ type: 'text', text: 'Reading.' }], usage } })}\n`,
      );
      writeSync(file, `${JSON.stringify({ type: 'user', timestamp: at, message: { role: 'user', content: [{ type: 'tool_result', content: result }] } })}\n`);
    }
    closeSync(file);
  }
};

/**
 * Starts the real loop on a repository with 200 landed trains of three riders each and 150 agent transcripts of two
 * megabytes, then times its /analytics answer, which the tab waits on (#3327). It must stay under half a second, and it
 * logs the time so the limit can be ratcheted from CI's numbers.
 */
test.skip(`the analytics tab's read answers within ${ANSWER_MS} ms`, { timeout: 180_000 }, async () => {
  const cwd = gitRepo(REPO);
  landedTrains(cwd);
  const config = mkdtempSync(path.join(tmpdir(), 'tf-claude-'));
  transcripts(config, cwd);
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('state/red'), GH_TOKEN: 'gho_analytics', CLAUDE_CONFIG_DIR: config });
  process.env.XDG_RUNTIME_DIR = env.XDG_RUNTIME_DIR;
  await expect
    .poll(
      () =>
        askLoop(REPO, 'GET', '/system').then(
          answer => answer.status,
          () => 0,
        ),
      { timeout: 30_000, interval: 500 },
    )
    .toBe(200);

  const sent = performance.now();
  const { status, body } = await askLoop(REPO, 'GET', '/analytics');
  const took = performance.now() - sent;
  const { events, tokens } = body as { events: { issue: number | null }[]; tokens: { agents: unknown[] } };

  // biome-ignore lint/suspicious/noConsole: the CI log keeps the number, so the limit can be ratcheted from it.
  console.log(`analytics over ${TRAINS} trains and ${TRANSCRIPTS} transcripts answered in ${Math.round(took)} ms`);
  expect(status).toBe(200);
  expect(events, 'every rider counts as a merge').toHaveLength(TRAINS * RIDERS);
  expect(
    events.every(({ issue }) => issue !== null),
    'each rider names its issue',
  ).toBe(true);
  expect(tokens.agents, 'each transcript counts').toHaveLength(TRANSCRIPTS);
  expect(took, `answered in ${Math.round(took)} ms`).toBeLessThan(ANSWER_MS);
});
