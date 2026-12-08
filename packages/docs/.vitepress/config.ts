import { defineConfig } from 'vitepress';
import { github, sidebar, specs } from './internals';

export default defineConfig({
  title: 'Twilight Factory',
  description: 'Merges by default, tests main after the fact, and fixes forward.',
  base: '/',
  themeConfig: {
    search: { provider: 'local' },
    nav: [
      { text: 'How it works', link: '/how-it-works' },
      { text: 'Internals', link: '/internals/' },
      { text: 'Incidents', link: '/incidents' },
      { text: 'GitHub', link: github },
    ],
    sidebar: {
      '/internals/': [{ text: 'Internals', link: '/internals/' }, ...sidebar(specs())],
      '/': [
        { text: 'Introduction', link: '/' },
        { text: 'How it works', link: '/how-it-works' },
        { text: 'Internals', link: '/internals/' },
        { text: 'Incidents', link: '/incidents' },
      ],
    },
    socialLinks: [{ icon: 'github', link: github }],
  },
});
