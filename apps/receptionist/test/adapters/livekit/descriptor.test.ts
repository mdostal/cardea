// S1.110: the LiveKit runtime's descriptor is complete, strict and checked offline.
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createRegistry, type DoctorContext } from '@cardea/conversation';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import {
  LiveKitSettingsSchema,
  livekitRuntimeDescriptor,
  SPEECH_KEY_SECRET,
  SPEECH_SERVER_KEY_SECRET,
} from '../../../src/adapters/voice-runtime/livekit/descriptor.js';
import { LIVEKIT_SERVER_PINS } from '../../../src/adapters/voice-runtime/livekit/pins.js';
import { CAPABILITY_IDS } from '../../../src/capabilities.js';
import { binaryPath } from '../../../src/tunnel/binary.js';
import type { CloudflaredPins } from '../../../src/tunnel/pins.js';

const FAKE_SERVER = Buffer.from('#!/bin/sh\necho fake livekit-server\n');
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

const PINS: CloudflaredPins = {
  ...LIVEKIT_SERVER_PINS,
  version: '9999.1.0',
  url: (asset) => `https://downloads.invalid/${asset}`,
  assets: {
    'linux-x64': { asset: 'fake.tar.gz', format: 'tgz', assetSha256: 'a'.repeat(64), binarySha256: sha(FAKE_SERVER) },
  },
};

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

/** A home with one receptionist directory; the doctor finds the home from it. */
function home(): { home: string; dir: string } {
  const root = mkdtempSync(join(tmpdir(), 'cardea-livekit-descriptor-'));
  scratch.push(root);
  const dir = join(root, 'receptionists', 'front-desk');
  mkdirSync(dir, { recursive: true });
  return { home: root, dir };
}

function doctorContext(dir: string, keys: readonly string[]): DoctorContext {
  return Object.freeze({
    scopeId: 'front-desk',
    displayName: 'Front desk',
    dir,
    hasSecret: async (name: string) => keys.includes(name),
    env: () => undefined,
  });
}

function install(homeDir: string, bytes: Buffer): string {
  const target = binaryPath(homeDir, PINS);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, bytes);
  chmodSync(target, 0o755);
  return target;
}

describe('LiveKit runtime descriptor', () => {
  it('descriptor complete and offline', async () => {
    const descriptor = livekitRuntimeDescriptor({ platform: 'linux', arch: 'x64', pins: PINS });

    // The registry accepts it: strict settings, declared secrets, steps, doctor and create.
    const registry = createRegistry({ capabilities: CAPABILITY_IDS, adapters: [descriptor] });
    expect(registry.byCapability('voice_runtime').map((d) => d.id)).toEqual(['voice_runtime.livekit']);

    // Strict settings with defaults; unknown keys and relative binary paths are refused.
    const defaults = LiveKitSettingsSchema.parse({});
    expect(defaults.stt.provider).toBe('openai');
    expect(defaults.tts.provider).toBe('openai');
    expect(defaults.serverBinary).toBeNull();
    expect(LiveKitSettingsSchema.safeParse({ extra: 1 }).success).toBe(false);
    expect(LiveKitSettingsSchema.safeParse({ stt: { provider: 'openai', model: 'm', extra: 1 } }).success).toBe(false);
    expect(LiveKitSettingsSchema.safeParse({ serverBinary: 'bin/livekit-server' }).success).toBe(false);
    expect(LiveKitSettingsSchema.safeParse({ endpointingDelayMs: 10 }).success).toBe(false);

    // Two optional secrets, receptionist-only: OpenAI's key, or your own speech server's (PANT-3460).
    expect(descriptor.secrets).toEqual([
      expect.objectContaining({ name: SPEECH_KEY_SECRET, receptionistOnly: true, required: false }),
      expect.objectContaining({ name: SPEECH_SERVER_KEY_SECRET, receptionistOnly: true, required: false }),
    ]);

    // A speech provider choice and a binary step.
    const steps = descriptor.wizardSteps.map((step) => step.id);
    expect(steps).toContain('speech_provider');
    expect(steps).toContain('server_binary');
    const provider = descriptor.wizardSteps.find((step) => step.id === 'speech_provider');
    expect(provider?.fields.find((field) => field.kind === 'choice')?.choices).toContain('openai');
    expect(provider?.help).toMatch(/transcript/);

    // Offline: the doctor never reaches the network.
    vi.stubGlobal(
      'fetch',
      vi.fn(() => {
        throw new Error('the doctor must not reach the network');
      }),
    );

    const fresh = home();
    // No binary yet: a note, since the voice page fetches it. The speech key is `speechFindings` (PANT-3460).
    let findings = await descriptor.doctor(doctorContext(fresh.dir, []));
    expect(findings.map((f) => f.level)).toEqual(['note']);
    expect(findings[0]?.message).toMatch(/not installed yet; cardea talk --voice downloads it/);

    // A binary whose hash does not match.
    install(fresh.home, Buffer.from('#!/bin/sh\necho tampered\n'));
    findings = await descriptor.doctor(doctorContext(fresh.dir, [SPEECH_KEY_SECRET]));
    expect(findings[0]).toMatchObject({ level: 'fail', message: expect.stringMatching(/SHA-256/) });
    expect(findings[0]?.fix).toMatch(/set CARDEA_LIVEKIT_SERVER/);

    // The pinned binary and the key: all ok.
    install(fresh.home, FAKE_SERVER);
    findings = await descriptor.doctor(doctorContext(fresh.dir, [SPEECH_KEY_SECRET]));
    expect(findings.map((f) => f.level)).toEqual(['ok']);

    // A platform with no pinned release: the fix is the installed-path setting.
    const mac = livekitRuntimeDescriptor({ platform: 'darwin', arch: 'arm64', pins: PINS });
    findings = await mac.doctor(doctorContext(fresh.dir, [SPEECH_KEY_SECRET]));
    expect(findings[0]).toMatchObject({ level: 'fail', fix: expect.stringMatching(/set CARDEA_LIVEKIT_SERVER/) });

    // An operator-installed binary given by path: present and executable, or a named failure.
    const installed = join(fresh.home, 'own-livekit-server');
    const byPath = livekitRuntimeDescriptor({
      platform: 'darwin',
      arch: 'arm64',
      pins: PINS,
      serverBinaryFor: async () => installed,
    });
    findings = await byPath.doctor(doctorContext(fresh.dir, [SPEECH_KEY_SECRET]));
    expect(findings[0]).toMatchObject({ level: 'fail', message: expect.stringMatching(/missing/) });
    writeFileSync(installed, FAKE_SERVER);
    chmodSync(installed, 0o755);
    findings = await byPath.doctor(doctorContext(fresh.dir, [SPEECH_KEY_SECRET]));
    expect(findings[0]?.level).toBe('ok');

    // The one `cardea talk --voice` is told of in the environment counts for the doctor too.
    const told = { ...doctorContext(fresh.dir, [SPEECH_KEY_SECRET]), env: () => installed };
    expect((await mac.doctor(told))[0]).toMatchObject({ level: 'ok', message: expect.stringContaining(installed) });
  });
});
