import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';

const read = (file: string) => readFileSync(new URL(`../../../agents/review/${file}`, import.meta.url), 'utf8');

// #1925: tf gives the review agent a ranked brief of what merged since its last run, and runs it on Opus.
describe('The review agent', () => {
  test('asks for the merged brief and runs on Opus', () => {
    const config: { merged?: boolean; model?: string } = JSON.parse(read('agent.json'));
    expect(config.merged).toBe(true);
    expect(config.model).toBe('claude-opus-5-5');
  });

  test('starts from the brief, ranks by risk, reviews beyond it and splits the work across subagents', () => {
    const brief = read('system.md');
    expect(brief).toContain('.state/merged/brief.md');
    expect(brief).toContain('.tf/review/');
    expect(brief).toContain('without a train');
    expect(brief).toContain('Docs-only');
    expect(brief).toContain('it can choose to review anything it wants');
    expect(brief).toContain('it should also use sub agents freely');
    expect(brief).not.toContain("--since='25 hours ago'");
  });
});
