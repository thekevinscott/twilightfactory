import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = 'api.github.com/repos/thekevinscott/twilightfactory';
const RUNS = `${REPO}/actions/workflows/tests.yml/runs.json`;
const REFS = `${REPO}/git/refs/heads`;

// A copy of `fixture` whose newest tests run on main is green on `sha`, and where GitHub takes a move of the green branch (#1698).
export const greenFixture = (fixture: string, sha: string) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-green-'));
  cpSync(fileURLToPath(new URL(`./fixtures/${fixture}`, import.meta.url)), dir, { recursive: true });
  const green = {
    id: 9,
    status: 'completed',
    conclusion: 'success',
    created_at: '2026-01-01T00:00:00Z',
    run_started_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:10:00Z',
    head_sha: sha,
    display_title: 'Tests (plain)',
    html_url: 'https://github.com/thekevinscott/twilightfactory/actions/runs/9',
  };
  mkdirSync(path.dirname(path.join(dir, RUNS)), { recursive: true });
  writeFileSync(path.join(dir, RUNS), JSON.stringify({ total_count: 1, workflow_runs: [green] }));
  mkdirSync(path.join(dir, REFS), { recursive: true });
  writeFileSync(path.join(dir, REFS, 'green.json'), JSON.stringify({ ref: 'refs/heads/green', object: { sha, type: 'commit' } }));
  return dir;
};
