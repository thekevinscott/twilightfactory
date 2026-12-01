import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { assetFor, installArchive, tuicrPath } from 'twilight-tuicr';
import { expect, test } from 'vitest';

const fixtureArchive = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tuicr-fixture-'));
  const binary = path.join(dir, 'tuicr');
  writeFileSync(binary, '#!/bin/sh\necho fake tuicr\n');
  chmodSync(binary, 0o755);
  const archive = path.join(dir, 'tuicr.tar.gz');
  execFileSync('tar', ['-czf', archive, '-C', dir, 'tuicr']);
  return { archive, sha256: createHash('sha256').update(readFileSync(archive)).digest('hex') };
};

test('installArchive extracts the binary when the checksum matches', async () => {
  const { archive, sha256 } = fixtureArchive();
  const dest = path.join(mkdtempSync(path.join(tmpdir(), 'tuicr-dest-')), 'bin');
  const binary = await installArchive(archive, sha256, dest, 'tuicr');
  expect(binary).toBe(path.join(dest, 'tuicr'));
  expect(execFileSync(binary).toString()).toBe('fake tuicr\n');
});

test('installArchive rejects an archive whose checksum does not match', async () => {
  const { archive } = fixtureArchive();
  const dest = path.join(mkdtempSync(path.join(tmpdir(), 'tuicr-dest-')), 'bin');
  await expect(installArchive(archive, '0'.repeat(64), dest, 'tuicr')).rejects.toThrow(/sha256 mismatch/);
  expect(existsSync(dest)).toBe(false);
});

test('assetFor picks the pinned release asset for each platform', () => {
  expect(assetFor({ platform: 'linux', arch: 'x64', libc: 'glibc' })).toEqual({
    name: 'tuicr-0.30.0-x86_64-unknown-linux-gnu.tar.gz',
    url: 'https://github.com/agavra/tuicr/releases/download/v0.30.0/tuicr-0.30.0-x86_64-unknown-linux-gnu.tar.gz',
    // biome-ignore lint/security/noSecrets: a pinned release checksum
    sha256: 'd2a7299bb1d31e9f5cffeb071316c2e453f62dabb081e18e266ac31da696acbf',
    binary: 'tuicr',
  });
  expect(assetFor({ platform: 'linux', arch: 'arm64', libc: 'musl' }).name).toBe('tuicr-0.30.0-aarch64-unknown-linux-musl.tar.gz');
  // biome-ignore lint/security/noSecrets: a pinned release checksum
  expect(assetFor({ platform: 'darwin', arch: 'arm64' }).sha256).toBe('082eb71cb9d6513f47d9571975f31a84318bc08893a306d110112ee6edabd276');
  expect(assetFor({ platform: 'win32', arch: 'x64' })).toMatchObject({ name: 'tuicr-0.30.0-x86_64-pc-windows-msvc.zip', binary: 'tuicr.exe' });
  expect(() => assetFor({ platform: 'freebsd', arch: 'x64' })).toThrow(/no tuicr 0\.30\.0 build for freebsd-x64/);
});

test('tuicrPath points at the binary inside the package', () => {
  expect(tuicrPath()).toMatch(/packages\/tuicr\/bin\/tuicr$/);
});
