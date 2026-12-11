import { execFile } from 'node:child_process';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import * as gh from 'twilight-gh';

// Every job log tf has read, one file each by job id, beside the runs (#3393). Readers read logs only from here; a log
// not here yet is read from GitHub once, through gh, and kept. Derived from GitHub, so ignored by git. Agents' tools read
// it too, so it names the settings folder rather than load dirsql (#1474).
export const JOB_LOGS_DIR = path.join('.twilightfactory', 'job-logs');

type GitHub = ReturnType<typeof gh.client>;

// `cwd` is the main checkout, where the loop keeps its store.
export const storedJobLogs =
  (cwd: string, github: GitHub, repo: string): gh.JobLogReader =>
  async jobId => {
    const dir = path.join(cwd, JOB_LOGS_DIR);
    const file = path.join(dir, `${jobId}.log`);
    const known = await readFile(file, 'utf8').catch(() => undefined);
    if (known !== undefined) {
      return known;
    }
    const log = await gh.jobLog(github, repo, jobId);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, '.gitignore'), '*\n');
    const temp = `${file}.${process.pid}`;
    await writeFile(temp, log);
    await rename(temp, file);
    return log;
  };

// An agent's worktree reaches the store in its main checkout through git's common dir.
export const storeCheckout = async (cwd: string) =>
  path.dirname((await promisify(execFile)('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd, encoding: 'utf8' })).stdout.trim());
