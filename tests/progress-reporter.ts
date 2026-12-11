import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Reporter, TestCase, TestModule, TestRunEndReason } from 'vitest/node';

const firstLine = (error: { message?: string; name?: string } | undefined) => {
  const line = error?.message
    ?.split('\n')
    .find(text => text.trim() !== '')
    ?.trim();
  if (!line) {
    return;
  }
  return error?.name && !line.startsWith(error.name) ? `${error.name}: ${line}` : line;
};

// Writes the run's progress to a file; .github/scripts/tests-progress.mjs posts it from the runner, since the container has no network (#1025).
// Not under test-results/: the durations job reads every JSON file there as a test report.
export default class ProgressReporter implements Reporter {
  private readonly file: string;
  private done = 0;
  private total = 0;
  private readonly failed: string[] = [];

  constructor(file = 'tests-progress/progress.json') {
    this.file = file;
  }

  onTestModuleCollected(module: TestModule) {
    this.total += [...module.children.allTests()].length;
    this.write(false, 'interrupted');
  }

  onTestCaseResult(testCase: TestCase) {
    this.done += 1;
    const result = testCase.result();
    if (result.state === 'failed') {
      const message = firstLine(result.errors?.[0]);
      // Indented under its name, so the check's summary still reads one failed test per line (#2725).
      this.failed.push(message ? `${testCase.fullName}\n  ${message}` : testCase.fullName);
    }
    this.write(false, 'interrupted');
  }

  onTestRunEnd(_modules: readonly TestModule[], _errors: readonly unknown[], reason: TestRunEndReason) {
    this.write(true, reason);
  }

  private write(finished: boolean, reason: TestRunEndReason) {
    const ok = finished ? reason === 'passed' && this.failed.length === 0 : this.failed.length === 0;
    const progress = { done: this.done, total: this.total, failed: this.failed, finished, ok };
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      writeFileSync(`${this.file}.tmp`, JSON.stringify(progress));
      renameSync(`${this.file}.tmp`, this.file);
    } catch {
      // Progress is a nicety; a failed write must not touch the run.
    }
  }
}
