import { pages } from '../.vitepress/internals';

// biome-ignore lint/style/noDefaultExport: VitePress loads a dynamic route's paths through a default export.
export default {
  paths: () => pages().map(({ route, content }) => ({ params: { spec: route }, content })),
};
