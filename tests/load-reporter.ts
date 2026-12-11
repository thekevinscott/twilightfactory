import { readFileSync } from 'node:fs';
import { loadavg } from 'node:os';
import type { Reporter, TestCase, TestModule } from 'vitest/node';

// Throwaway for #2919: prints the run's wall time, the runner's peak memory and load, and its failures as a notice.
const usedMb = () => {
  const info = readFileSync('/proc/meminfo', 'utf8');
  const kb = (key: string) => Number(new RegExp(`^${key}:\\s+(\\d+)`, 'm').exec(info)?.[1] ?? 0);
  return Math.round((kb('MemTotal') - kb('MemAvailable')) / 1024);
};

// biome-ignore lint/style/noDefaultExport: vitest loads a reporter path by its default export.
export default class LoadReporter implements Reporter {
  private start = Date.now();
  private peakMb = 0;
  private peakLoad = 0;
  private passed = 0;
  private skipped = 0;
  private readonly failed: string[] = [];
  private timer: NodeJS.Timeout | undefined;

  onInit() {
    this.start = Date.now();
    this.timer = setInterval(() => {
      this.peakMb = Math.max(this.peakMb, usedMb());
      this.peakLoad = Math.max(this.peakLoad, loadavg()[0] ?? 0);
    }, 500);
    this.timer.unref();
  }

  onTestCaseResult(testCase: TestCase) {
    const { state } = testCase.result();
    if (state === 'failed') {
      this.failed.push(`${testCase.module.moduleId.replace(/.*\/tests\//, '')} > ${testCase.name}`);
    } else if (state === 'passed') {
      this.passed += 1;
    } else {
      this.skipped += 1;
    }
  }

  onTestRunEnd(_modules: readonly TestModule[]) {
    clearInterval(this.timer);
    const shard = process.argv.find(arg => arg.startsWith('--shard='))?.slice(8) ?? 'all';
    const workers = process.argv.find(arg => arg.startsWith('--maxWorkers='))?.slice(13) ?? 'default';
    const body = [
      `workers=${workers} shard=${shard} wall=${Math.round((Date.now() - this.start) / 1000)}s peakUsedMb=${this.peakMb} peakLoad1=${this.peakLoad.toFixed(1)} passed=${this.passed} failed=${this.failed.length} skipped=${this.skipped}`,
      ...this.failed.map(name => `FAIL ${name}`),
    ].join('%0A');
    process.stdout.write(`\n::notice title=load ${workers}w ${shard}::${body}\n`);
  }
}
