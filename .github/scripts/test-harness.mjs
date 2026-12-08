// What decides which tests run. A run-ci pull request's own run uses its branch's copy of these, so one that
// changes them could narrow the run that judges it (#1718).
const TEST_HARNESS = ['.github/workflows/tests.yml', '.github/actions/setup-tests/', 'tests/docker/', 'tests/vitest.config.ts'];
export const testHarnessChanges = paths =>
  paths.filter(path => TEST_HARNESS.some(harness => (harness.endsWith('/') ? path.startsWith(harness) : path === harness)));

// A patch whose every edit moves a `uses:` action to another version of itself. That doesn't change what the run tests.
const USES = /^\s*(?:-\s+)?uses:\s*[^@\s]+@\S+\s*$/;
export const onlyActionBumps = patch => {
  if (typeof patch !== 'string') {
    return false;
  }
  const removed = [];
  const added = [];
  for (const line of patch.split('\n')) {
    const [sign] = line;
    if (line.startsWith('@@') || (sign !== '-' && sign !== '+')) {
      continue;
    }
    const body = line.slice(1);
    if (!USES.test(body)) {
      return false;
    }
    (sign === '-' ? removed : added).push(body.replace(/@\S+/, '@'));
  }
  return removed.length > 0 && removed.length === added.length && removed.every((line, i) => line === added[i]);
};

// `files` as GitHub lists a pull request's files.
export const harnessChangesOf = files =>
  testHarnessChanges(
    files.filter(file => !(file.status === 'modified' && onlyActionBumps(file.patch))).flatMap(file => [file.filename, file.previous_filename].filter(Boolean)),
  );
