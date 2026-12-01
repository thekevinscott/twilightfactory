import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";
import { build } from "esbuild";

const piDir = dirname(dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"))));

await build({
  entryPoints: ["dist/main.js"],
  outfile: "dist/bundle.js",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  logLevel: "error",
  banner: { js: "import { createRequire as __tfCreateRequire } from 'node:module'; const require = __tfCreateRequire(import.meta.url);" },
  // pi's chunks resolve jiti, themes and workers from import.meta.url, so keep each chunk's own URL.
  plugins: [
    {
      name: "pi-require",
      setup(b) {
        b.onLoad({ filter: /pi-coding-agent[\\/]dist[\\/]bundle[\\/].*\.js$/ }, async (args) => ({
          contents: readFileSync(args.path, "utf8").replaceAll("import.meta.url", JSON.stringify(pathToFileURL(args.path).href)),
          loader: "js",
        }));
      },
    },
  ],
  alias: { "@earendil-works/pi-coding-agent": join(piDir, "dist/bundle/index.js") },
  external: ["dirsql", "typescript", "twilight-tuicr"],
});

writeFileSync(
  "dist/cli-bundle.js",
  `#!/usr/bin/env node\nimport { enableCompileCache } from "node:module";\nenableCompileCache();\nprocess.env.PI_PACKAGE_DIR ??= ${JSON.stringify(piDir)};\nawait import("./bundle.js");\n`,
);

// Second variant: tf unbundled, pi from its own prebuilt bundle.
mkdirSync("distpb", { recursive: true });
for (const file of readdirSync("dist")) {
  if (!file.endsWith(".js") || ["bundle.js", "cli-bundle.js"].includes(file)) {
    continue;
  }
  const source = readFileSync(join("dist", file), "utf8").replaceAll('"@earendil-works/pi-coding-agent"', JSON.stringify(join(piDir, "dist/bundle/index.js")));
  writeFileSync(join("distpb", file), source);
}
writeFileSync(
  "distpb/cli.js",
  `import { enableCompileCache } from "node:module";\nenableCompileCache();\nprocess.env.PI_PACKAGE_DIR ??= ${JSON.stringify(piDir)};\nawait import("./main.js");\n`,
);
