import { describe, expect, test } from 'vitest';
import { decide, mergeSetting } from '../../../.github/scripts/main-is-green.mjs';

const run = (status: string, conclusion: string | null = null) => ({ status, conclusion, html_url: 'https://example.com/run' });

describe('With merge = "train"', () => {
  test('a PR labeled run-ci gets no tests run dispatched for it', () => {
    expect(decide({ train: true, optedIn: true, ownRun: null, mainRun: run('completed', 'success') })).toMatchObject({ dispatch: false });
  });

  test('a PR labeled run-ci is judged by main, like any other', () => {
    expect(decide({ train: true, optedIn: true, ownRun: run('completed', 'success'), mainRun: run('completed', 'failure') })).toMatchObject({
      pass: false,
      dispatch: false,
    });
  });

  test('the gate reads the setting from .twilightfactory.toml', () => {
    expect(mergeSetting('merge = "train"')).toBe('train');
    expect(mergeSetting('after_pull = "just install"\n')).toBe('merge');
    expect(mergeSetting('[review]\nmerge = "train"\n')).toBe('merge');
  });
});
