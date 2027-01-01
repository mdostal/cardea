// The `cardea start` hook for local voice: one server and worker per receptionist with local voice, its
// link announced and never logged, everything stopped on stop, and a failed start stops what started.
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultLimits } from '@cardea/conversation';
import { afterEach, describe, expect, it } from 'vitest';
import { LiveKitSettingsSchema } from '../../../src/adapters/voice-runtime/livekit/descriptor.js';
import { createConversationHost } from '../../../src/channels/host.js';
import {
  LIVEKIT_START_HOOK,
  livekitStartHook,
  type VoiceReceptionist,
} from '../../../src/channels/local/voice-start-hook.js';
import { SCRIPT_EPOCH_MS, scriptedLlm } from '../../../src/channels/scripted.js';
import type { StartHookContext } from '../../../src/core/start-hooks.js';
import { createSafetyFactories } from '../../../src/safety/factories.js';
import { captureLogger } from '../../http/support.js';
import { baseConfig } from '../../screening/fixtures.js';
import { events, freePorts, until, wrapper } from '../../support/fake-livekit.js';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function receptionist(slug: string, serverBinary: string): VoiceReceptionist {
  const safety = createSafetyFactories({ limits: defaultLimits, clock: { now: () => SCRIPT_EPOCH_MS } });
  const host = createConversationHost({
    loadConfig: async () => baseConfig(),
    llm: async () => scriptedLlm([]),
    clock: { now: () => SCRIPT_EPOCH_MS },
    newId: () => `${slug}-1`,
    outcomeSink: { record: async () => {} },
    guardFactory: safety.guardFactory,
    monitorFactory: safety.monitorFactory,
    limits: defaultLimits,
  });
  return {
    slug,
    host,
    salt: `${slug}-salt`,
    settings: LiveKitSettingsSchema.parse({}),
    serverBinary,
    speechKey: 'test-key-speech-key',
  };
}

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-voice-hook-'));
  dirs.push(dir);
  const file = join(dir, 'events.jsonl');
  const capture = captureLogger();
  const ctx = { home: dir, env: {}, log: capture.log, operatorUrl: 'http://127.0.0.1:1' } as StartHookContext;
  return {
    dir,
    file,
    capture,
    ctx,
    worker: { nodeBinary: wrapper(dir, 'worker', file, '-'), workerScript: 'worker.js' },
  };
}

describe('local voice start hook', () => {
  it('one pair per receptionist; the link is announced, not logged', async () => {
    const { dir, file, capture, ctx, worker } = await setup();
    const server = wrapper(dir, 'server', file, '-');
    const announced: Array<[string, string]> = [];
    // Two receptionists need six ports from the base up.
    const basePort = await freePorts(6);
    const hook = livekitStartHook({
      receptionists: async () => [receptionist('alpha', server), receptionist('beta', server)],
      announce: (slug, link) => announced.push([slug, link]),
      basePort,
      worker,
    });
    expect(hook.name).toBe(LIVEKIT_START_HOOK);
    await hook.start(ctx);
    expect(announced.map(([slug]) => slug)).toEqual(['alpha', 'beta']);
    expect(announced[0]?.[1]).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/talk\/alpha\?t=[\w-]+$/);
    const ports = events(file)
      .filter((e) => e.role === 'server' && e.start)
      .map((e) => Number(/^port: (\d+)$/m.exec(e.args?.[2] ?? '')?.[1]));
    expect(ports).toEqual([basePort, basePort + 3]);
    for (const [, link] of announced) expect(capture.text()).not.toContain(new URL(link).searchParams.get('t'));

    await until(() => events(file).filter((e) => e.role === 'worker' && e.start).length === 2);
    await hook.stop();
    expect(events(file).filter((e) => e.term)).toHaveLength(4);
  });

  it('a failed start stops what started', async () => {
    const { dir, file, ctx, worker } = await setup();
    const server = wrapper(dir, 'server', file, '-');
    // The second receptionist's server dies once the first one's worker is up.
    const failing = join(dir, 'failing.sh');
    writeFileSync(
      failing,
      `#!/bin/sh\nuntil grep -q '"role":"worker","start"' "${file}"; do sleep 0.05; done\nexit 1\n`,
    );
    chmodSync(failing, 0o755);
    const hook = livekitStartHook({
      receptionists: async () => [receptionist('alpha', server), receptionist('beta', failing)],
      announce: () => {},
      basePort: await freePorts(6),
      worker,
    });
    await expect(hook.start(ctx)).rejects.toThrow();
    expect(
      events(file)
        .filter((e) => e.term)
        .map((e) => e.role),
    ).toEqual(['worker', 'server']);
  });
});
