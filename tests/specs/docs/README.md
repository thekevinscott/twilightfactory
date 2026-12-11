# docs tests

Specs for the docs site in packages/docs. Some run a real VitePress build into a temp folder and read the HTML; pages.test.ts serves the built site and walks it in a headless Chromium. internals.test.ts and the prose specs build from a fixture tests folder through TF_DOCS_TESTS, so they don't depend on the real suite. The builds are slow, so these specs carry long timeouts.
