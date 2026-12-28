import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { binaryPath, ensureBinary, extractFromTgz, installedBinaryMatches } from '../../src/tunnel/binary.js';
import type { Fetcher } from '../../src/tunnel/check.js';
import { CLOUDFLARED_PINS, type CloudflaredPins } from '../../src/tunnel/pins.js';
import { testHomeRoot } from '../support/test-home.js';

const RIGHT = Buffer.from('#!/bin/sh\necho fake cloudflared\n');
const WRONG = Buffer.from('#!/bin/sh\necho tampered\n');
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/** A one-file ustar archive, gzipped, shaped like the macOS cloudflared assets. */
function tgz(name: string, body: Buffer): Buffer {
  const header = Buffer.alloc(512);
  header.write(name, 0, 'utf8');
  header.write('0000755\0', 100);
  header.write(`${body.length.toString(8).padStart(11, '0')}\0`, 124);
  header.write('0', 156);
  header.write('ustar\0', 257);
  header.write('        ', 148);
  let sum = 0;
  for (const byte of header) sum += byte;
  header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
  const padded = Buffer.concat([body, Buffer.alloc((512 - (body.length % 512)) % 512)]);
  return gzipSync(Buffer.concat([header, padded, Buffer.alloc(1024)]));
}

const ARCHIVE = tgz('cloudflared', RIGHT);

const PINS: CloudflaredPins = {
  version: '9999.1.0',
  url: (asset) => `https://downloads.invalid/${asset}`,
  assets: {
    'linux-x64': { asset: 'fake-linux-amd64', format: 'raw', assetSha256: sha(RIGHT), binarySha256: sha(RIGHT) },
    'darwin-arm64': {
      asset: 'fake-darwin-arm64.tgz',
      format: 'tgz',
      assetSha256: sha(ARCHIVE),
      binarySha256: sha(RIGHT),
    },
  },
};

function serving(body: Buffer | undefined): Fetcher & { calls: string[] } {
  const calls: string[] = [];
  const fetcher = async (url: string) => {
    calls.push(url);
    return {
      status: body === undefined ? 404 : 200,
      text: async () => '',
      arrayBuffer: async () => {
        const bytes = body ?? Buffer.alloc(0);
        return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
      },
    };
  };
  return Object.assign(fetcher, { calls });
}

const home = () => testHomeRoot();

describe('S1.88 cloudflared binary fetch', () => {
  it('checksum gate', async () => {
    const fetcher = serving(RIGHT);

    const installed = await ensureBinary({ platform: 'linux', arch: 'x64', home: home(), fetcher, pins: PINS });

    expect(installed).toEqual({ path: binaryPath(home(), PINS), version: '9999.1.0', downloaded: true });
    expect(installed.path).toBe(join(home(), 'tools', 'cloudflared', '9999.1.0', 'cloudflared'));
    expect(fetcher.calls).toEqual(['https://downloads.invalid/fake-linux-amd64']);
    expect(readFileSync(installed.path)).toEqual(RIGHT);
    expect(statSync(installed.path).mode & 0o777).toBe(0o755);
    expect(statSync(dirname(installed.path)).mode & 0o777).toBe(0o700);
    expect(readdirSync(dirname(installed.path))).toEqual(['cloudflared']);
    expect(installedBinaryMatches(home(), 'linux', 'x64', PINS)).toBe('ok');

    // A second run reuses the verified binary without downloading.
    const again = await ensureBinary({ platform: 'linux', arch: 'x64', home: home(), fetcher, pins: PINS });
    expect(again.downloaded).toBe(false);
    expect(fetcher.calls).toHaveLength(1);
  });

  it('checksum gate for a gzipped tar asset', async () => {
    const installed = await ensureBinary({
      platform: 'darwin',
      arch: 'arm64',
      home: home(),
      fetcher: serving(ARCHIVE),
      pins: PINS,
    });

    expect(readFileSync(installed.path)).toEqual(RIGHT);
    expect(statSync(installed.path).mode & 0o777).toBe(0o755);
    expect(extractFromTgz(ARCHIVE, 'missing')).toBeUndefined();
  });

  it('mismatch leaves nothing', async () => {
    const started = ensureBinary({ platform: 'linux', arch: 'x64', home: home(), fetcher: serving(WRONG), pins: PINS });

    await expect(started).rejects.toMatchObject({ code: 'checksum_mismatch' });
    await expect(started).rejects.toThrow(/does not match its pinned SHA-256, so nothing was installed/);
    const dir = dirname(binaryPath(home(), PINS));
    expect(existsSync(dir) ? readdirSync(dir) : []).toEqual([]);
    expect(installedBinaryMatches(home(), 'linux', 'x64', PINS)).toBe('missing');
  });

  it('a tampered installed binary is replaced', async () => {
    await ensureBinary({ platform: 'linux', arch: 'x64', home: home(), fetcher: serving(RIGHT), pins: PINS });
    writeFileSync(binaryPath(home(), PINS), WRONG);
    expect(installedBinaryMatches(home(), 'linux', 'x64', PINS)).toBe('mismatch');

    const installed = await ensureBinary({
      platform: 'linux',
      arch: 'x64',
      home: home(),
      fetcher: serving(RIGHT),
      pins: PINS,
    });

    expect(installed.downloaded).toBe(true);
    expect(readFileSync(installed.path)).toEqual(RIGHT);
  });

  it('unsupported platform names the alternative', async () => {
    const fetcher = serving(RIGHT);

    const started = ensureBinary({ platform: 'win32', arch: 'x64', home: home(), fetcher, pins: PINS });

    await expect(started).rejects.toMatchObject({ code: 'unsupported_platform' });
    await expect(started).rejects.toThrow(/no pinned release asset for win32-x64/);
    await expect(started).rejects.toThrow(/"own_url"/);
    expect(fetcher.calls).toEqual([]);
    expect(installedBinaryMatches(home(), 'win32', 'x64', PINS)).toBe('unsupported');
  });

  it('a failed download names the alternative', async () => {
    const started = ensureBinary({
      platform: 'linux',
      arch: 'x64',
      home: home(),
      fetcher: serving(undefined),
      pins: PINS,
    });

    await expect(started).rejects.toMatchObject({ code: 'download_failed' });
    await expect(started).rejects.toThrow(/HTTP 404.*own_url/);
  });

  it('the shipped pins cover the supported platforms with full hashes', () => {
    expect(Object.keys(CLOUDFLARED_PINS.assets).sort()).toEqual([
      'darwin-arm64',
      'darwin-x64',
      'linux-arm64',
      'linux-x64',
      'win32-x64',
    ]);
    for (const pin of Object.values(CLOUDFLARED_PINS.assets)) {
      expect(pin.assetSha256).toMatch(/^[0-9a-f]{64}$/);
      expect(pin.binarySha256).toMatch(/^[0-9a-f]{64}$/);
      if (pin.format === 'raw') expect(pin.binarySha256).toBe(pin.assetSha256);
    }
    expect(CLOUDFLARED_PINS.url('x')).toBe(
      `https://github.com/cloudflare/cloudflared/releases/download/${CLOUDFLARED_PINS.version}/x`,
    );
  });
});
