// Fetches a pinned release (cloudflared by default) into the instance home. The asset is hashed in memory and
// compared with the pin before a single byte reaches the disk; only a verified binary is written, and it
// is made executable only after it is fully written. No shell is involved: the macOS and Linux archives are
// unpacked here with zlib and a minimal tar reader, and the Windows zip archives with zlib and a minimal
// zip reader. On Windows the executable is `<name>.exe`, as in the release assets.

import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, closeSync, constants, existsSync, readFileSync, renameSync, rmSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync, inflateRawSync } from 'node:zlib';
import { syncToDisk } from '../home/durable.js';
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

/** The executable's file name on a platform: `<name>.exe` on Windows, `<name>` elsewhere. */
export function executableName(name: string, platform: string = process.platform): string {
  return platform === 'win32' ? `${name}.exe` : name;
}
const alternativeOf = (pins: CloudflaredPins): string => pins.alternative ?? OWN_ADDRESS_ALTERNATIVE;

/**
 * `<home>/tools/<name>/<version>/<name>` (`<name>.exe` on Windows), `<name>` being `cloudflared` unless the
 * pins name another tool.
 */
export function binaryPath(
  home: string,
  pins: CloudflaredPins = CLOUDFLARED_PINS,
  platform: string = process.platform,
): string {
  return join(home, 'tools', nameOf(pins), pins.version, executableName(nameOf(pins), platform));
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
  const target = binaryPath(options.home, pins, options.platform);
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
  const fileName = executableName(nameOf(pins), options.platform);
  const binary =
    pin.format === 'tgz'
      ? extractFromTgz(asset, fileName)
      : pin.format === 'zip'
        ? extractFromZip(asset, fileName)
        : asset;
  if (binary === undefined || sha256(binary) !== pin.binarySha256) throw mismatch(pin.asset, pins);

  const dir = join(options.home, 'tools', nameOf(pins), pins.version);
  mkdirPrivate(dir);
  const temp = join(dir, `.${fileName}.${randomBytes(8).toString('hex')}.tmp`);
  try {
    const fd = openPrivate(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL);
    try {
      writeSync(fd, binary);
      syncToDisk(fd);
    } finally {
      closeSync(fd);
    }
    // The one deliberate mode change: the verified, fully written file becomes executable. Windows has no
    // executable bit (the `.exe` name makes it runnable), so nothing is changed there.
    if (options.platform !== 'win32') chmodSync(temp, EXECUTABLE_MODE);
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
  const target = binaryPath(home, pins, platform);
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

const ZIP_END = 0x06054b50;
const ZIP_CENTRAL = 0x02014b50;
const ZIP_LOCAL = 0x04034b50;
const ZIP_STORED = 0;
const ZIP_DEFLATED = 8;
/** The largest executable read from an archive; the pinned ones are under 100 MB. */
const ZIP_MAX_ENTRY = 512 * 1024 * 1024;

/**
 * Returns the contents of the first file named `name` (in any directory) in a zip archive, or undefined.
 * Only what the Windows release assets use is read: the central directory, stored or deflated entries, no
 * zip64 and no encryption. Anything else answers undefined, which the caller reports as a checksum mismatch.
 * The entry's name is only compared, never used as a path.
 */
export function extractFromZip(archive: Uint8Array, name: string): Buffer | undefined {
  const zip = Buffer.from(archive.buffer, archive.byteOffset, archive.byteLength);
  // The end record is the last 22 bytes plus a comment of at most 65535 bytes.
  let end = -1;
  for (let at = zip.length - 22; at >= 0 && at >= zip.length - 22 - 0xffff; at -= 1) {
    if (zip.readUInt32LE(at) === ZIP_END) {
      end = at;
      break;
    }
  }
  if (end === -1) return undefined;
  const entries = zip.readUInt16LE(end + 10);
  let offset = zip.readUInt32LE(end + 16);
  for (let index = 0; index < entries; index += 1) {
    if (offset + 46 > zip.length || zip.readUInt32LE(offset) !== ZIP_CENTRAL) return undefined;
    const flags = zip.readUInt16LE(offset + 8);
    const method = zip.readUInt16LE(offset + 10);
    const compressed = zip.readUInt32LE(offset + 20);
    const size = zip.readUInt32LE(offset + 24);
    const nameLength = zip.readUInt16LE(offset + 28);
    const extraLength = zip.readUInt16LE(offset + 30);
    const commentLength = zip.readUInt16LE(offset + 32);
    const local = zip.readUInt32LE(offset + 42);
    if (offset + 46 + nameLength > zip.length) return undefined;
    const entryName = zip.subarray(offset + 46, offset + 46 + nameLength).toString('utf8');
    offset += 46 + nameLength + extraLength + commentLength;
    const baseName = entryName.split(/[\\/]/).pop();
    if (baseName !== name || entryName.endsWith('/')) continue;
    if ((flags & 0x1) !== 0 || compressed === 0xffffffff || size === 0xffffffff || size > ZIP_MAX_ENTRY) {
      return undefined;
    }
    if (local + 30 > zip.length || zip.readUInt32LE(local) !== ZIP_LOCAL) return undefined;
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    if (start + compressed > zip.length) return undefined;
    const data = zip.subarray(start, start + compressed);
    try {
      if (method === ZIP_STORED) return compressed === size ? Buffer.from(data) : undefined;
      if (method !== ZIP_DEFLATED) return undefined;
      const body = inflateRawSync(data, { maxOutputLength: ZIP_MAX_ENTRY });
      return body.length === size ? body : undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}
