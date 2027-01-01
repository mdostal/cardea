import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Secret } from '@cardea/conversation';
import { expect, it, vi } from 'vitest';
import { calendarResult, googlePreflight, redirectResult } from '../../src/adapters/calendar/google/preflight.js';
import { chromeForScope, stableChrome } from '../../src/adapters/channel/meet-browser/chrome.js';
import { chromeFile, installChrome, stablePackage } from '../../src/adapters/channel/meet-browser/install.js';
import { CHROME_PINS } from '../../src/adapters/channel/meet-browser/pins.js';
import { probeTurn } from '../../src/adapters/voice-runtime/gemini-live/probe.js';
import { createLiveWire } from '../../src/adapters/voice-runtime/gemini-live/wire.js';
import { linkage, seatChecks } from '../../src/core/meeting-doctor.js';
import { cardea } from '../cli/helpers.js';
import { testHomeRoot } from '../support/test-home.js';

it('keeps setup as an init alias and runs seven scoped checks without installing anything', async () => {
  const env = { CARDEA_HOME: testHomeRoot() };
  const init = await cardea(
    env,
    'setup',
    '--yes',
    '--receptionist',
    'studio',
    '--brand',
    'Example Studio',
    '--blurb',
    'Design consulting.',
    '--no-record-audio',
  );
  expect(init.exitCode, init.err).toBe(0);
  vi.stubEnv('PATH', '');
  try {
    const result = await cardea(env, 'doctor', 'studio', '--meetings', '--json');
    expect(result.exitCode).toBe(1);
    const rows = JSON.parse(result.out);
    expect(rows).toHaveLength(7);
    for (const row of rows) {
      expect(row.level).toMatch(/^(ok|warn|fail)$/);
      expect(row.fix).toBeTruthy();
    }
    expect(rows[0].fix).toContain('setup chrome');
    const refused = await cardea(env, 'setup', 'chrome', '--yes');
    expect(refused.exitCode).not.toBe(0);
    expect(refused.err).toMatch(/confirm|interactive/);
  } finally {
    vi.unstubAllEnvs();
  }
});

it.runIf(process.platform === 'linux' && process.arch === 'x64' && hasDpkg())(
  'extracts a fixture package privately and finds its executable from the joiner scope',
  async () => {
    const root = testHomeRoot();
    const pkg = join(root, 'fixture');
    mkdirSync(join(pkg, 'DEBIAN'), { recursive: true });
    mkdirSync(join(pkg, 'opt/google/chrome'), { recursive: true });
    writeFileSync(
      join(pkg, 'DEBIAN/control'),
      'Package: fixture\nVersion: 1\nArchitecture: all\nMaintainer: Example\nDescription: fixture\n',
    );
    writeFileSync(join(pkg, chromeFile), 'fixture', { mode: 0o755 });
    const file = join(root, 'fixture.deb');
    execFileSync('dpkg-deb', ['--build', pkg, file]);
    const bytes = readFileSync(file);
    const pins = {
      version: '1',
      url: (name: string) => `https://dl.google.com/pool/${name}`,
      packages: {
        x64: { file: 'fixture.deb', size: bytes.byteLength, sha256: createHash('sha256').update(bytes).digest('hex') },
      },
    };
    const served = (body: Uint8Array) => async (url: string | URL | Request, init?: RequestInit) => {
      expect(url).toBe('https://dl.google.com/pool/fixture.deb');
      expect(init?.redirect).toBe('error');
      return new Response(new Uint8Array(body));
    };
    // B3: a package that is not the pinned one is refused before anything is unpacked.
    const changed = new Uint8Array(bytes);
    changed[changed.length - 1] = (changed[changed.length - 1] ?? 0) ^ 1;
    await expect(installChrome(root, served(changed), pins)).rejects.toThrow(/SHA-256 differs/);
    await expect(installChrome(root, served(bytes.subarray(0, bytes.length - 1)), pins)).rejects.toThrow(/size/);
    await expect(installChrome(root, served(Buffer.concat([bytes, bytes])), pins)).rejects.toThrow(/larger/);
    expect(existsSync(join(root, 'chrome-stable'))).toBe(false);
    expect(readdirSync(root).filter((name) => name.startsWith('.chrome-'))).toEqual([]);
    await installChrome(root, served(bytes), pins);
    expect(stableChrome(root)).toBe(join(root, 'chrome-stable', chromeFile));
    expect(chromeForScope(join(root, 'a/b/c/d'))).toBe(stableChrome(root));
  },
);

it('takes Google’s pinned package for this processor and none where Google makes none (PANT-4117)', () => {
  expect(stablePackage('x64')).toMatch(
    /^https:\/\/dl\.google\.com\/linux\/chrome\/deb\/pool\/.*_\d[\d.]+-\d+_amd64\.deb$/,
  );
  expect(stablePackage('arm64')).toMatch(
    /^https:\/\/dl\.google\.com\/linux\/chrome\/deb\/pool\/.*_\d[\d.]+-\d+_arm64\.deb$/,
  );
  expect(stablePackage('riscv64')).toBeUndefined();
  // Every pin names one exact version, its size and a full SHA-256: never "current".
  for (const pin of Object.values(CHROME_PINS.packages)) {
    expect(pin.file).toContain(CHROME_PINS.version);
    expect(pin.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(pin.size).toBeGreaterThan(50_000_000);
  }
});

function hasDpkg() {
  try {
    execFileSync('dpkg-deb', ['--version']);
    return true;
  } catch {
    return false;
  }
}

it('proves only a separate display, releases it and reads sign-in separately', async () => {
  const stop = vi.fn(async () => {});
  const start = vi.fn(() => ({
    acquire: async () => ({ adapter: 'xvfb' as const, display: ':9', env: { DISPLAY: ':9' } }),
    stop,
    current: () => undefined,
    check: () => ({ ok: true as const, adapter: 'xvfb' as const }),
  }));
  const status = vi.fn(async () => 'signed_out');
  const prove = vi.fn(async () => true);
  expect((await seatChecks('chrome', 'desktop', status, start, prove))[1]?.level).toBe('fail');
  expect(start).not.toHaveBeenCalled();
  const results = await seatChecks('chrome', 'auto', status, start, prove);
  expect(prove).toHaveBeenCalledWith('chrome', { DISPLAY: ':9' });
  expect(results.map((r) => r.level)).toEqual(['ok', 'ok', 'fail']);
  expect((await seatChecks('chrome', 'auto', async () => 'signed_in', start, prove))[2]?.level).toBe('ok');
  expect((await seatChecks('chrome', 'auto', status, start, async () => false))[1]?.level).toBe('fail');
  expect(stop).toHaveBeenCalledTimes(3);
  expect(status).toHaveBeenCalledTimes(1);
});

it('uses calendarList.get and returns only the project number from Google errors', async () => {
  const calls: string[] = [];
  const key = Secret.of('fixture');
  const results = await googlePreflight({ clientId: 'sample', calendar: 'primary' }, key, key, async (url, init) => {
    calls.push(String(url));
    if (String(url).endsWith('/primary'))
      return Response.json(
        {
          error: {
            code: 403,
            message: 'Google Calendar API has not been used in project 123456 before or it is disabled. PRIVATE',
            errors: [{ domain: 'usageLimits', reason: 'accessNotConfigured' }],
          },
        },
        { status: 403 },
      );
    if (String(init?.body).includes('authorization_code'))
      return Response.json({ error: 'redirect_uri_mismatch', error_description: 'Bad Request' }, { status: 400 });
    return Response.json({ access_token: 'test', expires_in: 3600 });
  });
  expect(calls).toContain('https://www.googleapis.com/calendar/v3/users/me/calendarList/primary');
  expect(results[0]?.fix).toContain('calendar-json.googleapis.com/overview?project=123456');
  expect(results[1]?.fix).toContain('http://127.0.0.1:');
  expect(JSON.stringify(results)).not.toContain('PRIVATE');
  expect(
    calendarResult(403, {
      error: { details: [{ reason: 'SERVICE_DISABLED', metadata: { consumer: 'projects/987' } }] },
    }).fix,
  ).toContain('project=987');
  expect(calendarResult(200, {}).level).toBe('ok');
  expect(redirectResult('invalid_grant').level).toBe('warn');
  expect(redirectResult('invalid_client').level).toBe('fail');
});

it('detects missing linkage and an empty attendee filter', () => {
  expect(linkage(false, false, false).level).toBe('fail');
  expect(linkage(true, false, true).level).toBe('fail');
  expect(linkage(false, true, true).level).toBe('ok');
  expect(linkage(true, false, false).level).toBe('ok');
});

it.each([true, false])('requires a completed turn with audio (%s)', async (audio) => {
  const wire = await createLiveWire({ model: 'gemini-3.1-flash-live-preview', apiKey: 'fixture' });
  let receive = (_frame: string) => {};
  const close = vi.fn();
  const send = vi.fn();
  const result = probeTurn(wire, 'Kore', () => ({
    onMessage(cb) {
      receive = cb;
    },
    onClose() {},
    send,
    close,
  }));
  receive(JSON.stringify({ setupComplete: {} }));
  if (audio)
    receive(
      JSON.stringify({
        serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: 'AQI=' } }] } },
      }),
    );
  receive(JSON.stringify({ serverContent: { turnComplete: true } }));
  expect(await result).toBe(audio);
  expect(send).toHaveBeenCalledTimes(2);
  expect(close).toHaveBeenCalledOnce();
});
