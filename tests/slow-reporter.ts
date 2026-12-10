import type { Reporter, TestModule } from 'vitest/node';

// Temporary, for #2737: prints the slowest tests and files as one GitHub notice, which the public check-run annotations API shows.
const onTestRunEnd = (modules: readonly TestModule[]) => {
  const tests = modules.flatMap(module =>
    [...module.children.allTests()].map(test => ({
      name: `${module.moduleId.replace(/^.*?tests\/specs\//, '')} > ${test.fullName}`,
      ms: Math.round(test.diagnostic()?.duration ?? 0),
    })),
  );
  tests.sort((a, b) => b.ms - a.ms);
  const files = modules
    .map(module => ({ name: module.moduleId.replace(/^.*?tests\/specs\//, ''), ms: Math.round(module.diagnostic().duration) }))
    .sort((a, b) => b.ms - a.ms);
  const total = tests.reduce((sum, test) => sum + test.ms, 0);
  const lines = [
    `tests ${tests.length} sum ${total}ms; over 1s: ${tests.filter(t => t.ms > 1000).length}, sum over 1s ${tests.filter(t => t.ms > 1000).reduce((s, t) => s + t.ms, 0)}ms`,
    ...tests.slice(0, 40).map(t => `T ${t.ms} ${t.name}`),
    ...files.slice(0, 25).map(f => `F ${f.ms} ${f.name}`),
  ];
  const body = lines.join('\n').replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
  process.stdout.write(`\n::notice title=slowest::${body}\n`);
};

// biome-ignore lint/style/noDefaultExport: vitest loads a reporter path by its default export.
export default class SlowReporter implements Reporter {
  onTestRunEnd = onTestRunEnd;
}
