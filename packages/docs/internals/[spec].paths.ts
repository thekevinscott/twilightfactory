import { page, specs } from '../.vitepress/internals';

// biome-ignore lint/style/noDefaultExport: VitePress loads a dynamic route's paths through a default export.
export default {
  paths: () => specs().map((spec) => ({ params: { spec: spec.route }, content: page(spec) })),
};
