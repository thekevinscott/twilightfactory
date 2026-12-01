import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { chmod, mkdtemp, readFile, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

export const VERSION = "0.30.0";

const packageFile = (name: string) => fileURLToPath(new URL(`../${name}`, import.meta.url));

// SHA256SUMS is `sha256sum` output, so `sha256sum -c` checks downloaded assets against it.
const checksums = new Map(
  readFileSync(packageFile("SHA256SUMS"), "utf8")
    .trim()
    .split("\n")
    .map(line => {
      const [sha256 = "", name = ""] = line.split(/\s+/);
      return [name, sha256];
    }),
);

const ARCH: Record<string, string> = { x64: "x86_64", arm64: "aarch64" };
const OS: Record<string, string> = { linux: "unknown-linux-gnu", darwin: "apple-darwin", win32: "pc-windows-msvc" };

export interface Host {
  platform: string;
  arch: string;
  libc?: "glibc" | "musl";
}

export interface Asset {
  name: string;
  url: string;
  sha256: string;
  binary: string;
}

const binaryName = (platform: string) => (platform === "win32" ? "tuicr.exe" : "tuicr");

const currentHost = (): Host => {
  const { header } = process.report.getReport() as { header: { glibcVersionRuntime?: string } };
  return { platform: process.platform, arch: process.arch, libc: header.glibcVersionRuntime ? "glibc" : "musl" };
};

export const assetFor = (host: Host = currentHost()): Asset => {
  const os = host.platform === "linux" && host.libc === "musl" ? "unknown-linux-musl" : OS[host.platform];
  const name = `tuicr-${VERSION}-${ARCH[host.arch]}-${os}.${host.platform === "win32" ? "zip" : "tar.gz"}`;
  const sha256 = checksums.get(name);
  if (!sha256) { throw new Error(`no tuicr ${VERSION} build for ${host.platform}-${host.arch}`); }
  return {
    name,
    url: `https://github.com/agavra/tuicr/releases/download/v${VERSION}/${name}`,
    sha256,
    binary: binaryName(host.platform),
  };
};

export const binDir = packageFile("bin");

export const tuicrPath = () => path.join(binDir, binaryName(process.platform));

// Extracts to a sibling folder first, so a failed install never leaves a half-written dest.
export const installArchive = async (archive: string, sha256: string, dest: string, binary: string) => {
  const actual = createHash("sha256").update(await readFile(archive)).digest("hex");
  if (actual !== sha256) { throw new Error(`sha256 mismatch for ${archive}: expected ${sha256}, got ${actual}`); }
  const staging = await mkdtemp(path.join(path.dirname(dest), ".tuicr-"));
  try {
    await promisify(execFile)("tar", ["-xf", archive, "-C", staging]);
    const extracted = path.join(staging, binary);
    await stat(extracted);
    await chmod(extracted, 0o755);
    await chmod(staging, 0o755);
    await rm(dest, { recursive: true, force: true });
    await rename(staging, dest);
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
  return path.join(dest, binary);
};
