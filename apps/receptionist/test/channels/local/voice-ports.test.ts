// Voice ports an install chooses (PANT-3634): two installs on one machine, each with its own
// CARDEA_VOICE_PORT_BASE and CARDEA_VOICE_LINK_PORT, both take a talk page call and a SIP call with every
// voice listener (livekit-server's three ports, the worker link, the talk page and the worker's health
// server) on its own ports.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultLimits } from '@cardea/conversation';
import { afterEach, describe, expect, it } from 'vitest';
import { createSipLine } from '../../../src/adapters/channel/phone-sip/calls.js';
import { sipRoomPrefix } from '../../../src/adapters/channel/phone-sip/control.js';
import { SipBridgeSchema } from '../../../src/adapters/channel/phone-sip/descriptor.js';
import { LiveKitSettingsSchema } from '../../../src/adapters/voice-runtime/livekit/descriptor.js';
import { createConversationHost } from '../../../src/channels/host.js';
import { livekitStartHook, type VoiceReceptionist } from '../../../src/channels/local/voice-start-hook.js';
import { SCRIPT_EPOCH_MS, scriptedLlm } from '../../../src/channels/scripted.js';
import type { CallOutcome } from '../../../src/contracts/index.js';
import { ListenConfigError } from '../../../src/core/listen-config.js';
import type { StartHook, StartHookContext } from '../../../src/core/start-hooks.js';
import { receptionistVoicePorts, resolveVoicePorts, voicePortList } from '../../../src/core/voice-ports.js';
import { createSafetyFactories } from '../../../src/safety/factories.js';
import { captureLogger } from '../../http/support.js';
import { baseConfig } from '../../screening/fixtures.js';
import { events, freePorts, until, wrapper } from '../../support/fake-livekit.js';
import { fakeSipControl, fixtureTargets, SIP_FIXTURE_CALLER, sipTrunkFixture } from '../../support/fake-sip.js';

const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});

describe('voice ports from the environment', () => {
  it('keeps today’s defaults when nothing is set', () => {
    expect(resolveVoicePorts({})).toEqual({});
    expect(receptionistVoicePorts({}, 0, 7880)).toEqual({ signal: 7880 });
    expect(receptionistVoicePorts({}, 2, 7880)).toEqual({ signal: 7886 });
  });

  it('gives receptionist i three ports from each block', () => {
    const ports = resolveVoicePorts({ CARDEA_VOICE_PORT_BASE: '40002', CARDEA_VOICE_LINK_PORT: '40005' });
    expect(ports).toEqual({ basePort: 40002, linkPort: 40005 });
    expect(receptionistVoicePorts(ports, 1, 7880)).toEqual({ signal: 40005, link: 40008 });
    expect(voicePortList(ports, 1, 7880).map((p) => p.port)).toEqual([40002, 40005, 40003, 40006, 40004, 40007]);
  });

  it('refuses a bad value or overlapping blocks, naming the variable', () => {
    expect(() => resolveVoicePorts({ CARDEA_VOICE_PORT_BASE: 'x' })).toThrow(/CARDEA_VOICE_PORT_BASE/);
    expect(() => resolveVoicePorts({ CARDEA_VOICE_LINK_PORT: '65534' })).toThrow(ListenConfigError);
    expect(() => resolveVoicePorts({ CARDEA_VOICE_PORT_BASE: '40000', CARDEA_VOICE_LINK_PORT: '40002' })).toThrow(
      /overlap/,
    );
    expect(() => receptionistVoicePorts({ basePort: 65_530 }, 2, 7880)).toThrow(/run past 65535/);
  });
});

/** One install: its own environment, home, receptionist, SIP line and start hook. */
async function install(slug: string, env: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), `cardea-voice-ports-${slug}-`));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'events.jsonl');
  const talkRoom = `talk-${slug}-0a1b2c3d`;
  const sipRoom = `${sipRoomPrefix(slug)}1`;
  const safety = createSafetyFactories({ limits: defaultLimits, clock: { now: () => SCRIPT_EPOCH_MS } });
  let nextId = 0;
  const host = createConversationHost({
    loadConfig: async () => baseConfig(),
    llm: async () => scriptedLlm([{ say: 'Thanks. What is the project about?', action: null }]),
    clock: { now: () => SCRIPT_EPOCH_MS },
    newId: () => `${slug}-${++nextId}`,
    outcomeSink: { record: async () => {} },
    guardFactory: safety.guardFactory,
    monitorFactory: safety.monitorFactory,
    limits: defaultLimits,
  });
  const control = fakeSipControl();
  // livekit-sip puts the company's caller in the room before the worker joins it.
  control.ring(sipRoom, { identity: 'sip_caller', number: SIP_FIXTURE_CALLER });
  const line = createSipLine({ trunk: sipTrunkFixture(slug), forwardMode: 'bridge', maxConcurrentCalls: 3 });
  const desk: VoiceReceptionist = {
    slug,
    host,
    salt: `${slug}-salt`,
    settings: LiveKitSettingsSchema.parse({}),
    serverBinary: wrapper(dir, 'server', file, '-'),
    speechKey: 'test-key-speech-key',
    sip: {
      line,
      bridge: SipBridgeSchema.parse({}),
      host,
      salt: `${slug}-salt`,
      targets: fixtureTargets(),
      control,
    },
  };
  const outcomes: CallOutcome[] = [];
  const links: string[] = [];
  const ports = resolveVoicePorts(env);
  const hook: StartHook = livekitStartHook({
    receptionists: async () => [desk],
    announce: (_slug, link) => links.push(link),
    ...ports,
    onOutcome: (_slug, outcome) => outcomes.push(outcome),
    // The worker joins once the line serves, as livekit-sip's dispatch would, and each caller hangs up
    // once answered: the line lets a live call run to its end before it stops.
    worker: {
      nodeBinary: wrapper(dir, 'worker', file, `${talkRoom},${sipRoom}`, { joinDelayMs: 500, hangUp: true }),
      workerScript: 'worker.js',
    },
  });
  const capture = captureLogger();
  const ctx = { home: dir, env, log: capture.log, operatorUrl: 'http://127.0.0.1:1' } as StartHookContext;
  return { file, hook, ctx, links, outcomes, talkRoom, sipRoom };
}

/** The ports livekit-server was told to take, from its config body. */
function serverPorts(file: string): number[] {
  const body = events(file).find((e) => e.role === 'server' && e.start)?.args?.[2] ?? '';
  return ['port', '  tcp_port', '  udp_port'].map((key) => Number(new RegExp(`^${key}: (\\d+)$`, 'm').exec(body)?.[1]));
}

const answered = (file: string, room: string): boolean =>
  events(file).some((e) => e.role === 'worker' && e.room === room && e.got?.t === 'turn_done');

describe('two installs on one machine', () => {
  it('each runs local voice and phone-sip calls on the ports it was given', async () => {
    // Each install's block: three for livekit-server, three for the link, talk page and health server.
    const blockA = await freePorts(6);
    let blockB = await freePorts(6);
    while (Math.abs(blockB - blockA) < 6) blockB = await freePorts(6);
    const envA = { CARDEA_VOICE_PORT_BASE: String(blockA), CARDEA_VOICE_LINK_PORT: String(blockA + 3) };
    const envB = { CARDEA_VOICE_PORT_BASE: String(blockB), CARDEA_VOICE_LINK_PORT: String(blockB + 3) };
    const a = await install('alpha', envA);
    const b = await install('beta', envB);

    await a.hook.start(a.ctx);
    cleanup.push(() => a.hook.stop());
    await b.hook.start(b.ctx);
    cleanup.push(() => b.hook.stop());

    for (const [one, base] of [
      [a, blockA],
      [b, blockB],
    ] as const) {
      // Both calls answered: the talk page's and the SIP caller's.
      await until(() => answered(one.file, one.talkRoom) && answered(one.file, one.sipRoom));
      expect(serverPorts(one.file)).toEqual([base, base + 1, base + 2]);
      const worker = events(one.file).find((e) => e.role === 'worker' && e.start);
      expect(worker?.env).toContain('CARDEA_VOICE_WORKER_PORT');
      expect(new URL(one.links[0] ?? '').port).toBe(String(base + 4));
      // No fake child found a port of its own taken.
      expect(events(one.file).filter((e) => e.busy !== undefined)).toEqual([]);
    }

    // Every listener sits in its install's block: nothing is free there while both run.
    for (const base of [blockA, blockB]) {
      for (let port = base; port < base + 6; port++) {
        if (port === base + 2) continue; // UDP media, checked through the server's config above.
        expect(await tcpFree(port), `port ${port}`).toBe(false);
      }
    }

    await a.hook.stop();
    await b.hook.stop();
    expect(a.outcomes).toHaveLength(2);
    expect(b.outcomes).toHaveLength(2);
  });
});

async function tcpFree(port: number): Promise<boolean> {
  const { createServer } = await import('node:net');
  const server = createServer();
  return new Promise((resolve) => {
    server.once('error', () => resolve(false));
    server.listen({ host: '127.0.0.1', port, exclusive: true }, () => server.close(() => resolve(true)));
  });
}
