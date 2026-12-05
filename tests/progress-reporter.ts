export default class ProgressReporter {
  readonly file: string;
  constructor(file = 'test-results/progress.json') {
    this.file = file;
  }
  onTestModuleCollected(_module: unknown) {
    return this.file;
  }
  onTestCaseResult(_testCase: unknown) {
    return this.file;
  }
  onTestRunEnd(_modules: unknown, _errors: unknown, _reason: string) {
    return this.file;
  }
}
