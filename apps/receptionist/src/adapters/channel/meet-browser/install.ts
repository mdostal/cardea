import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, createWriteStream } from 'node:fs';
import { access, mkdtemp, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { CHROME_PINS, type ChromePins } from './pins.js';

/** Google's own package for `arch` at the pinned version, or undefined where Google makes none for Linux. */
export function stablePackage(arch: string = process.arch, pins: ChromePins = CHROME_PINS): string | undefined {
  const pin = pins.packages[arch];
  return pin && pins.url(pin.file);
}
export const chromeFile = 'opt/google/chrome/chrome';

/** Thrown when the downloaded package is not the pinned one. Nothing of it was unpacked. */
export class ChromePackageMismatchError extends Error {
  constructor(what: string) {
    super(
      `The Chrome package is not the one this Cardea version expects (${what}). Nothing was installed. Try again; if it fails again, install google-chrome-stable from Google's own site or update Cardea.`,
    );
    this.name = 'ChromePackageMismatchError';
  }
}

async function* packageBytes(body: ReadableStream<Uint8Array>, limit: number, seen: (chunk: Uint8Array) => void) {
  const reader = body.getReader();
  let size = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) return;
      size += chunk.value.byteLength;
      if (size > limit) throw new ChromePackageMismatchError('it is larger than the pinned size');
      seen(chunk.value);
      yield chunk.value;
    }
  } finally {
    await reader.cancel();
  }
}

// Stage inside the install so publication is atomic. No package scripts or elevated privileges. The package
// is checked against the pinned size and SHA-256 (pins.ts) before anything is unpacked; a package that
// differs is deleted unread.
export async function installChrome(home: string, download = fetch, pins: ChromePins = CHROME_PINS) {
  const pin = pins.packages[process.arch];
  if (process.platform !== 'linux' || !pin) throw new Error('Chrome Stable setup requires Linux on x64 or arm64.');
  const stage = await mkdtemp(join(home, '.chrome-'));
  try {
    const deb = join(stage, 'chrome.deb');
    const root = join(stage, 'root');
    const signal = AbortSignal.timeout(120000);
    const response = await download(pins.url(pin.file), { redirect: 'error', signal });
    if (!response.ok || !response.body) throw new Error('Chrome download failed');
    const hash = createHash('sha256');
    let size = 0;
    const bytes = packageBytes(response.body, pin.size, (chunk) => {
      size += chunk.byteLength;
      hash.update(chunk);
    });
    await pipeline(bytes, createWriteStream(deb, { flags: 'wx', mode: 0o600 }), { signal });
    if (size !== pin.size) throw new ChromePackageMismatchError('its size differs from the pinned size');
    if (hash.digest('hex') !== pin.sha256) throw new ChromePackageMismatchError('its SHA-256 differs from the pin');
    await promisify(execFile)('dpkg-deb', ['--extract', deb, root], { timeout: 60000 });
    await access(join(root, chromeFile), constants.X_OK);
    await rename(root, join(home, 'chrome-stable'));
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
