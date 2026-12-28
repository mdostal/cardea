// Fetches a pinned release (cloudflared by default) into the instance home. The asset is hashed in memory and
// compared with the pin before a single byte reaches the disk; only a verified binary is written, and it
// is made executable only after it is fully written. No shell is involved: the macOS archives are
// unpacked here with zlib and a minimal tar reader.

import { createHash, randomBytes } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  constants,
  existsSync,
  fsyncSync,
  readFileSync,
  renameSync,
  rmSync,
  writeSync,
} from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { mkdirPrivate, openPrivate } from '../home/guards.js';
import type { Fetcher } from './check.js';
import { CLOUDFLARED_PINS, type CloudflaredAssetPin, type CloudflaredPins } from './pins.js';
import { OWN_ADDRESS_ALTERNATIVE, TunnelError } from './port.js';

const BINARY_NAME = 'cloudflared';
const EXECUTABLE_MODE = 0o755;
const DOWNLOAD_TIMEOUT_MS = 120_000;

export interface EnsureBinaryOptions {
  platform: NodeJS.Platform;
  arch: string;
  home: string;
  fetcher?: Fetcher;
  pins?: CloudflaredPins;
}

export interface InstalledBinary {
  path: string;
  version: string;
  /** False when a verified binary was already in place and nothing was downloaded. */
  downloaded: boolean;
}

const nameOf = (pins: CloudflaredPins): string => pins.binaryName ?? BINARY_NAME;
const alternativeOf = (pins: CloudflaredPins): string => pins.alternative ?? OWN_ADDRESS_ALTERNATIVE;

/** `<home>/tools/<name>/<version>/<name>`, `<name>` being `cloudflared` unless the pins name another tool. */
export function binaryPath(home: string, pins: CloudflaredPins = CLOUDFLARED_PINS): string {
  return join(home, 'tools', nameOf(pins), pins.version, nameOf(pins));
}

/** The pin for a platform, or a TunnelError (`unsupported_platform`) naming the own-address alternative. */
export function pinFor(platform: string, arch: string, pins: CloudflaredPins = CLOUDFLARED_PINS): CloudflaredAssetPin {
  const pin = pins.assets[`${platform}-${arch}`];
  if (pin === undefined) {
    throw new TunnelError(
      'unsupported_platform',
      `${nameOf(pins)} ${pins.version} has no pinned release asset for ${platform}-${arch}, so Cardea cannot ${pins.purpose ?? 'start a quick tunnel'} here. ${alternativeOf(pins)}`,
    );
  }
  return pin;
}

/**
 * Makes sure the pinned tool is installed under `<home>/tools/<name>/<version>/` (directories
 * 0700, the binary 0755) and returns its path. An installed binary whose hash matches the pin is reused;
 * one that does not match is deleted and fetched again.
 */
export async function ensureBinary(options: EnsureBinaryOptions): Promise<InstalledBinary> {
  const pins = options.pins ?? CLOUDFLARED_PINS;
  const pin = pinFor(options.platform, options.arch, pins);
  const target = binaryPath(options.home, pins);
  if (existsSync(target)) {
    if (sha256(readFileSync(target)) === pin.binarySha256) {
      return { path: target, version: pins.version, downloaded: false };
    }
    rmSync(target, { force: true });
  }

  const fetcher = options.fetcher ?? fetch;
  const url = pins.url(pin.asset);
  let asset: Buffer;
  try {
    const response = await fetcher(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
    if (response.status !== 200) throw new Error(`HTTP ${response.status}`);
    asset = Buffer.from(await response.arrayBuffer());
  } catch (error) {
    throw new TunnelError(
      'download_failed',
      `Downloading ${pin.asset} (${nameOf(pins)} ${pins.version}) failed: ${(error as Error).message}. ${alternativeOf(pins)}`,
    );
  }

  if (sha256(asset) !== pin.assetSha256) throw mismatch(pin.asset, pins);
  const binary = pin.format === 'tgz' ? extractFromTgz(asset, nameOf(pins)) : asset;
  if (binary === undefined || sha256(binary) !== pin.binarySha256) throw mismatch(pin.asset, pins);

  const dir = join(options.home, 'tools', nameOf(pins), pins.version);
  mkdirPrivate(dir);
  const temp = join(dir, `.${nameOf(pins)}.${randomBytes(8).toString('hex')}.tmp`);
  try {
    const fd = openPrivate(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL);
    try {
      writeSync(fd, binary);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    // The one deliberate mode change: the verified, fully written file becomes executable.
    chmodSync(temp, EXECUTABLE_MODE);
    renameSync(temp, target);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
  return { path: target, version: pins.version, downloaded: true };
}

/** Offline: whether the installed binary exists and matches the pin. */
export function installedBinaryMatches(
  home: string,
  platform: string,
  arch: string,
  pins: CloudflaredPins = CLOUDFLARED_PINS,
): 'ok' | 'missing' | 'mismatch' | 'unsupported' {
  const pin = pins.assets[`${platform}-${arch}`];
  if (pin === undefined) return 'unsupported';
  const target = binaryPath(home, pins);
  if (!existsSync(target)) return 'missing';
  return sha256(readFileSync(target)) === pin.binarySha256 ? 'ok' : 'mismatch';
}

function mismatch(asset: string, pins: CloudflaredPins): TunnelError {
  return new TunnelError(
    'checksum_mismatch',
    `The downloaded ${asset} (${nameOf(pins)} ${pins.version}) does not match its pinned SHA-256, so nothing was installed. ${alternativeOf(pins)}`,
  );
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/**
 * Returns the contents of the first regular file named `name` (in any directory) in a gzipped ustar
 * archive, or undefined. Only what the cloudflared archives use is read: 512-byte headers, octal sizes,
 * pax and GNU long-name records skipped as data.
 */
export function extractFromTgz(archive: Uint8Array, name: string): Buffer | undefined {
  const tar = gunzipSync(archive);
  let offset = 0;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) return undefined;
    const entryName = cString(header.subarray(0, 100));
    const prefix = cString(header.subarray(345, 500));
    const size = Number.parseInt(cString(header.subarray(124, 136)).trim() || '0', 8);
    const type = String.fromCharCode(header[156] ?? 0);
    const start = offset + 512;
    if (!Number.isFinite(size) || size < 0 || start + size > tar.length) return undefined;
    const fullName = prefix === '' ? entryName : `${prefix}/${entryName}`;
    const baseName = fullName.split('/').pop();
    if ((type === '0' || type === '\0') && baseName === name) return Buffer.from(tar.subarray(start, start + size));
    offset = start + Math.ceil(size / 512) * 512;
  }
  return undefined;
}

function cString(bytes: Uint8Array): string {
  const end = bytes.indexOf(0);
  return Buffer.from(end === -1 ? bytes : bytes.subarray(0, end)).toString('utf8');
}
