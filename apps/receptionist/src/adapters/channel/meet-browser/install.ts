import { execFile } from 'node:child_process';
import { constants, createWriteStream } from 'node:fs';
import { access, mkdtemp, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';

const packages: Readonly<Record<string, string>> = { x64: 'amd64', arm64: 'arm64' };

/** Google's own package for `arch`, or undefined where Google makes none for Linux. */
export function stablePackage(arch: string = process.arch): string | undefined {
  const name = packages[arch];
  return name && `https://dl.google.com/linux/direct/google-chrome-stable_current_${name}.deb`;
}
export const chromeFile = 'opt/google/chrome/chrome';

async function* packageBytes(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader();
  let size = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) return;
      size += chunk.value.byteLength;
      if (size > 512 * 1024 * 1024) throw new Error('Chrome package exceeds 512 MiB.');
      yield chunk.value;
    }
  } finally {
    await reader.cancel();
  }
}

// Stage inside the install so publication is atomic. No package scripts or elevated privileges.
export async function installChrome(home: string, download = fetch) {
  const source = stablePackage();
  if (process.platform !== 'linux' || !source) throw new Error('Chrome Stable setup requires Linux on x64 or arm64.');
  const stage = await mkdtemp(join(home, '.chrome-'));
  try {
    const deb = join(stage, 'chrome.deb');
    const root = join(stage, 'root');
    const signal = AbortSignal.timeout(120000);
    const response = await download(source, { redirect: 'error', signal });
    if (!response.ok || !response.body) throw new Error('Chrome download failed');
    await pipeline(packageBytes(response.body), createWriteStream(deb, { flags: 'wx', mode: 0o600 }), { signal });
    await promisify(execFile)('dpkg-deb', ['--extract', deb, root], { timeout: 60000 });
    await access(join(root, chromeFile), constants.X_OK);
    await rename(root, join(home, 'chrome-stable'));
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
