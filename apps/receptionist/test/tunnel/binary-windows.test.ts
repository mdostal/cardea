// PANT-3725: the pinned helper binaries on Windows. The platform is injected, so these run on Linux with no
// network; whether the fetched .exe files start on a real Windows computer is `windows-helper-binaries` in
// docs/live-checks.yaml (not_run).
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, win32 } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { LIVEKIT_SERVER_PINS } from '../../src/adapters/voice-runtime/livekit/pins.js';
import { createOperatorAddressService } from '../../src/operator-address/service.js';
import { findTailscale } from '../../src/operator-address/tailscale.js';
import { systemStoreSettings } from '../../src/settings/operator-address.js';
import {
  binaryPath,
  ensureBinary,
  executableName,
  extractFromZip,
  installedBinaryMatches,
} from '../../src/tunnel/binary.js';
import type { Fetcher } from '../../src/tunnel/check.js';
import { tunnelFindings } from '../../src/tunnel/doctor.js';
import { CLOUDFLARED_PINS, type CloudflaredPins } from '../../src/tunnel/pins.js';
import { whereHome } from '../settings/where-harness.js';
import { testHomeRoot } from '../support/test-home.js';
import { plainAnswers, request } from '../wizard/setup-support.js';

const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const EXE = Buffer.from('MZ fake windows executable\n'.repeat(40));
const OTHER = Buffer.from('MZ some other file\n');

interface Entry {
  name: string;
  body: Buffer;
  method?: 0 | 8;
  flags?: number;
}

/** A zip archive shaped like the LiveKit Windows asset: local headers, then the central directory. */
function zip(entries: Entry[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const method = entry.method ?? 8;
    const data = method === 8 ? deflateRawSync(entry.body) : entry.body;
    const name = Buffer.from(entry.name, 'utf8');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(entry.flags ?? 0, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(entry.body.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(entry.flags ?? 0, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(entry.body.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, data);
    centrals.push(central, name);
    offset += local.length + name.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

const ARCHIVE = zip([
  { name: 'LICENSE', body: OTHER },
  { name: 'livekit-server.exe', body: EXE },
]);

const PINS: CloudflaredPins = {
  version: '9999.2.0',
  binaryName: 'livekit-server',
  purpose: 'fetch the local voice server',
  alternative: 'Install livekit-server yourself.',
  url: (asset) => `https://downloads.invalid/${asset}`,
  assets: {
    'win32-x64': { asset: 'fake_windows_amd64.zip', format: 'zip', assetSha256: sha(ARCHIVE), binarySha256: sha(EXE) },
    'linux-x64': { asset: 'fake-linux', format: 'raw', assetSha256: sha(EXE), binarySha256: sha(EXE) },
  },
};

const RAW_PINS: CloudflaredPins = {
  version: '9999.3.0',
  url: (asset) => `https://downloads.invalid/${asset}`,
  assets: {
    'win32-x64': { asset: 'fake-windows-amd64.exe', format: 'raw', assetSha256: sha(EXE), binarySha256: sha(EXE) },
  },
};

function serving(body: Buffer): Fetcher & { calls: string[] } {
  const calls: string[] = [];
  const fetcher = async (url: string) => {
    calls.push(url);
    return {
      status: 200,
      text: async () => '',
      arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) as ArrayBuffer,
    };
  };
  return Object.assign(fetcher, { calls });
}

const home = () => testHomeRoot();

describe('PANT-3725 Windows helper binaries', () => {
  it('a raw .exe asset is installed as <name>.exe and checked offline', async () => {
    const fetcher = serving(EXE);
    const installed = await ensureBinary({ platform: 'win32', arch: 'x64', home: home(), fetcher, pins: RAW_PINS });

    expect(installed.path).toBe(join(home(), 'tools', 'cloudflared', '9999.3.0', 'cloudflared.exe'));
    expect(installed.path).toBe(binaryPath(home(), RAW_PINS, 'win32'));
    expect(fetcher.calls).toEqual(['https://downloads.invalid/fake-windows-amd64.exe']);
    expect(readFileSync(installed.path)).toEqual(EXE);
    expect(readdirSync(dirname(installed.path))).toEqual(['cloudflared.exe']);
    expect(installedBinaryMatches(home(), 'win32', 'x64', RAW_PINS)).toBe('ok');

    const again = await ensureBinary({ platform: 'win32', arch: 'x64', home: home(), fetcher, pins: RAW_PINS });
    expect(again.downloaded).toBe(false);
    expect(fetcher.calls).toHaveLength(1);
  });

  it('a zip asset is unpacked to <name>.exe after both hashes match', async () => {
    const installed = await ensureBinary({
      platform: 'win32',
      arch: 'x64',
      home: home(),
      fetcher: serving(ARCHIVE),
      pins: PINS,
    });

    expect(installed.path).toBe(join(home(), 'tools', 'livekit-server', '9999.2.0', 'livekit-server.exe'));
    expect(readFileSync(installed.path)).toEqual(EXE);
    expect(readdirSync(dirname(installed.path))).toEqual(['livekit-server.exe']);
    // No executable bit is set on Windows; the file keeps its private mode here on Linux.
    expect(statSync(installed.path).mode & 0o111).toBe(0);
  });

  it('a zip whose executable does not match leaves nothing', async () => {
    const tampered = zip([{ name: 'livekit-server.exe', body: OTHER }]);
    const pins: CloudflaredPins = {
      ...PINS,
      assets: {
        'win32-x64': { ...(PINS.assets['win32-x64'] as CloudflaredPins['assets'][string]), assetSha256: sha(tampered) },
      },
    };
    const started = ensureBinary({ platform: 'win32', arch: 'x64', home: home(), fetcher: serving(tampered), pins });

    await expect(started).rejects.toMatchObject({ code: 'checksum_mismatch' });
    await expect(started).rejects.toThrow(/nothing was installed\. Install livekit-server yourself/);
    expect(installedBinaryMatches(home(), 'win32', 'x64', pins)).toBe('missing');
  });

  it('the zip reader reads stored and nested entries and refuses what it cannot read', () => {
    expect(extractFromZip(ARCHIVE, 'livekit-server.exe')).toEqual(EXE);
    expect(
      extractFromZip(zip([{ name: 'bin/livekit-server.exe', body: EXE, method: 0 }]), 'livekit-server.exe'),
    ).toEqual(EXE);
    expect(extractFromZip(zip([{ name: 'bin\\livekit-server.exe', body: EXE }]), 'livekit-server.exe')).toEqual(EXE);
    expect(extractFromZip(ARCHIVE, 'missing.exe')).toBeUndefined();
    expect(extractFromZip(ARCHIVE, 'livekit-server')).toBeUndefined();
    // Encrypted entries, a truncated archive and bytes that are no zip are refused, not guessed at.
    expect(extractFromZip(zip([{ name: 'livekit-server.exe', body: EXE, flags: 1 }]), 'livekit-server.exe')).toBe(
      undefined,
    );
    expect(extractFromZip(ARCHIVE.subarray(0, ARCHIVE.length - 30), 'livekit-server.exe')).toBeUndefined();
    expect(extractFromZip(Buffer.from('not a zip at all'), 'livekit-server.exe')).toBeUndefined();
  });

  it('Linux and macOS keep the name without .exe', () => {
    expect(executableName('cloudflared', 'linux')).toBe('cloudflared');
    expect(executableName('cloudflared', 'darwin')).toBe('cloudflared');
    expect(executableName('cloudflared', 'win32')).toBe('cloudflared.exe');
    expect(binaryPath(home(), PINS, 'linux')).toBe(
      join(home(), 'tools', 'livekit-server', '9999.2.0', 'livekit-server'),
    );
  });

  it('the shipped Windows pins name the real release assets with full hashes', () => {
    const cloudflared = CLOUDFLARED_PINS.assets['win32-x64'];
    expect(cloudflared).toMatchObject({ asset: 'cloudflared-windows-amd64.exe', format: 'raw' });
    expect(cloudflared?.binarySha256).toBe(cloudflared?.assetSha256);
    const livekit = LIVEKIT_SERVER_PINS.assets['win32-x64'];
    expect(livekit).toMatchObject({ asset: `livekit_${LIVEKIT_SERVER_PINS.version}_windows_amd64.zip`, format: 'zip' });
    for (const pin of [cloudflared, livekit]) {
      expect(pin?.assetSha256).toMatch(/^[0-9a-f]{64}$/);
      expect(pin?.binarySha256).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(livekit?.binarySha256).not.toBe(livekit?.assetSha256);
    // Windows on ARM has no pin: no cloudflared build, and no LiveKit agent bindings.
    expect(CLOUDFLARED_PINS.assets['win32-arm64']).toBeUndefined();
    expect(LIVEKIT_SERVER_PINS.assets['win32-arm64']).toBeUndefined();
  });

  it('cardea doctor on Windows ARM refuses with the own-address way round', () => {
    const findings = tunnelFindings({
      home: home(),
      platform: 'win32',
      arch: 'arm64',
      settings: { tunnel: { provider: 'cloudflared' } },
    });
    expect(findings.find((finding) => finding.id === 'tunnel.binary')).toMatchObject({
      level: 'fail',
      message: expect.stringMatching(/no pinned asset for win32-arm64.*own_url/),
    });
  });

  it('Tailscale on Windows is the installed client, found in Program Files or on PATH', () => {
    const programFiles = 'D:\\Apps';
    const installed = win32.join(programFiles, 'Tailscale', 'tailscale.exe');
    const seen: string[] = [];
    const exists = (path: string) => {
      seen.push(path);
      return path === installed;
    };
    expect(findTailscale({ PATH: 'C:\\Tools;C:\\Windows', ProgramFiles: programFiles }, exists, 'win32')).toBe(
      installed,
    );
    expect(seen).toEqual(['C:\\Tools\\tailscale.exe', 'C:\\Windows\\tailscale.exe', installed]);

    const onPath = win32.join('C:\\Tools', 'tailscale.exe');
    expect(findTailscale({ Path: 'C:\\Tools' }, (path) => path === onPath, 'win32')).toBe(onPath);
    expect(findTailscale({ PATH: 'C:\\Tools' }, () => false, 'win32')).toBeUndefined();
    // Linux keeps its own lookup.
    expect(findTailscale({ PATH: '/opt/bin' }, (path) => path === '/opt/bin/tailscale', 'linux')).toBe(
      '/opt/bin/tailscale',
    );
  });

  it('choosing Tailscale on Windows without it installed refuses plainly and downloads nothing', async () => {
    const h = whereHome();
    await h.services.initInstance(h.home, request(plainAnswers('studio')));
    const cardeaHome = h.home;
    const service = createOperatorAddressService({
      store: systemStoreSettings,
      env: { PATH: '' },
      platform: 'win32',
      listener: () => {
        throw new Error('unexpected check');
      },
      fetcher: async () => {
        throw new Error('unexpected fetch');
      },
    });

    const set = service.set(cardeaHome, { provider: 'tailscale' }, { via: 'cli' });
    await expect(set).rejects.toMatchObject({ code: 'not_installed' });
    await expect(set).rejects.toThrow(
      /Tailscale is not installed on this machine\. Install it from https:\/\/tailscale\.com\/download/,
    );
  });
});
