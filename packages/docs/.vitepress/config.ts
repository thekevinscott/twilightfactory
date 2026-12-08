import { globSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitepress';

// The pages are the docs where they already live, so the site renders the repo itself and their relative links hold.
const root = fileURLToPath(new URL('../../..', import.meta.url));

// Pages outside this package can't resolve vue from their own folders.
const vue = path.dirname(createRequire(createRequire(import.meta.url).resolve('vitepress')).resolve('vue/package.json'));

const machines = ['system', 'issue', 'pull-request', 'agent', 'scheduled', 'state-machine'];

const pages = [
  'packages/docs/index.md',
  'packages/docs/flags.md',
  'packages/twilight-factory/docs/context.md',
  'packages/gh/README.md',
  ...machines.map(machine => `packages/state-machines/${machine}/README.md`),
];

const skipped = (name: string) => name === 'node_modules' || name === 'dist' || path.basename(name).startsWith('.');

export default defineConfig({
  title: 'Twilight Factory',
  description: 'Merges by default, tests main after the fact, and fixes forward.',
  base: '/twilightfactory/',
  srcDir: root,
  srcExclude: globSync('**/*.md', { cwd: root, exclude: skipped }).filter(file => !pages.includes(file)),
  rewrites: {
    'packages/docs/index.md': 'index.md',
    'packages/docs/flags.md': 'flags.md',
  },
  markdown: {
    // The pages are GitHub markdown, not Vue templates: `${{ inputs.kind }}` in inline code must stay text.
    config: md => {
      const codeInline = md.renderer.rules.code_inline;
      md.renderer.rules.code_inline = (...args) => codeInline?.(...args).replace('<code', '<code v-pre') ?? '';
    },
  },
  vite: { resolve: { alias: [{ find: /^vue(?=$|\/)/, replacement: vue }] } },
  themeConfig: {
    sidebar: [
      { text: 'How it works', link: '/packages/twilight-factory/docs/context' },
      {
        text: 'State machines',
        items: [
          { text: 'System', link: '/packages/state-machines/system/README' },
          { text: 'Issue', link: '/packages/state-machines/issue/README' },
          { text: 'Pull request', link: '/packages/state-machines/pull-request/README' },
          { text: 'Agent', link: '/packages/state-machines/agent/README' },
          { text: 'Scheduled', link: '/packages/state-machines/scheduled/README' },
          { text: 'State machine', link: '/packages/state-machines/state-machine/README' },
        ],
      },
      { text: 'GitHub', link: '/packages/gh/README' },
      { text: 'Flags', link: '/flags' },
    ],
    socialLinks: [{ icon: 'github', link: 'https://github.com/thekevinscott/twilightfactory' }],
  },
});
