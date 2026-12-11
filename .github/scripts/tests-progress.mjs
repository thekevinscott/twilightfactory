// Posts the tests job's progress, as tests/progress-reporter.ts writes it, to a check run on the commit under test (#1025).
// The tests run in a container with no network, so the reporter writes a file and this posts it from the runner.
// Usage: node tests-progress.mjs <progress.json>; SIGTERM completes the check run.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const INTERVAL = 5000;
const TIMEOUT = 10_000;
// GitHub caps output.summary at 65535 characters.
const SUMMARY_LIMIT = 65_000;

const output = ({ done, total, failed }) => {
  let summary = '';
  for (const name of failed) {
    const next = summary ? `${summary}\n${name}` : name;
    if (next.length > SUMMARY_LIMIT) {
      break;
    }
    summary = next;
  }
  return { title: `${done}/${total}`, summary };
};

export const createPoster = ({ env, fetch, log, now }) => {
  // A pull_request run's GITHUB_SHA is GitHub's merge commit; train-tests.yml names the head tf reads instead (#2725).
  const { GITHUB_TOKEN: token, GITHUB_REPOSITORY: repo } = env;
  const sha = env.PROGRESS_SHA || env.GITHUB_SHA;
  const enabled = Boolean(token && sha && repo);
  const base = `https://api.github.com/repos/${repo}/check-runs`;
  let id = null;
  let last = null;
  let sent = '';

  const call = async (method, url, body) => {
    try {
      const response = await fetch(url, {
        method,
        headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT),
      });
      if (!response.ok) {
        log(`tests progress: ${method} check run failed: HTTP ${response.status}`);
        return null;
      }
      return await response.json();
    } catch (error) {
      log(`tests progress: ${method} check run failed: ${String(error?.message ?? error).split('\n')[0]}`);
      return null;
    }
  };

  const send = async body => {
    if (id === null) {
      const created = await call('POST', base, { name: 'tests progress', head_sha: sha, ...body });
      id = created?.id ?? null;
      return;
    }
    await call('PATCH', `${base}/${id}`, body);
  };

  return {
    update: async progress => {
      const shown = output(progress);
      const key = JSON.stringify(shown);
      if (!enabled || key === sent || (last !== null && now() - last < INTERVAL)) {
        return;
      }
      last = now();
      sent = key;
      await send({ status: 'in_progress', output: shown });
    },
    finish: async progress => {
      if (!enabled) {
        return;
      }
      const conclusion = progress.finished && progress.ok ? 'success' : 'failure';
      await send({ status: 'completed', conclusion, output: output(progress) });
    },
  };
};

const read = file => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
};

const main = ([file]) => {
  const poster = createPoster({ env: process.env, fetch: globalThis.fetch, log: line => console.log(line), now: Date.now });
  const empty = { done: 0, total: 0, failed: [], finished: false, ok: false };
  let busy = null;
  const tick = () => {
    const progress = read(file);
    if (busy !== null || progress === null) {
      return;
    }
    busy = poster.update(progress).finally(() => {
      busy = null;
    });
  };
  const timer = setInterval(tick, 1000);
  process.once('SIGTERM', () => {
    clearInterval(timer);
    Promise.resolve(busy)
      .then(() => poster.finish(read(file) ?? empty))
      .finally(() => process.exit(0));
  });
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2));
}
