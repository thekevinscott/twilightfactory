import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { assetFor, binDir, installArchive } from "./index.js";

// The marker names the asset, so bumping the pin re-fetches.
const marker = path.join(binDir, ".asset");

const asset = assetFor();
const installed = await readFile(marker, "utf8").catch(() => "");

if (installed.trim() === asset.name) {
  process.stdout.write(`${asset.name} already installed\n`);
} else {
  // github.com caches the signed redirect per URL and serves it after its 5-minute
  // JWT expires (`618 jwt:expired`). A unique query gets a freshly signed one.
  const response = await fetch(`${asset.url}?fresh=${Date.now()}`);
  if (!response.ok) { throw new Error(`download of ${asset.url} failed: ${response.status} ${response.statusText}`); }
  const dir = await mkdtemp(path.join(tmpdir(), "twilight-tuicr-"));
  try {
    const archive = path.join(dir, asset.name);
    await writeFile(archive, Buffer.from(await response.arrayBuffer()));
    const binary = await installArchive(archive, asset.sha256, binDir, asset.binary);
    await writeFile(marker, `${asset.name}\n`);
    process.stdout.write(`installed ${binary}\n`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
