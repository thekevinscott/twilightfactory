import { defineConfig } from 'vitepress';

const github = 'https://github.com/thekevinscott/twilightfactory';

export default defineConfig({
  title: 'Twilight Factory',
  description: 'Merges by default, tests main after the fact, and fixes forward.',
  base: '/',
  themeConfig: {
    search: { provider: 'local' },
    nav: [
      { text: 'How it works', link: '/how-it-works' },
      { text: 'GitHub', link: github },
    ],
    sidebar: [
      { text: 'Introduction', link: '/' },
      { text: 'How it works', link: '/how-it-works' },
    ],
    socialLinks: [{ icon: 'github', link: github }],
  },
});
