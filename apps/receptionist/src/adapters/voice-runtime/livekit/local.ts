// Local voice for one receptionist (s1-livekit-runtime): the glue `cardea talk --voice` and the
// `cardea start` hook share. It starts the supervised pair (livekit-server in development mode on
// loopback, then the agent worker), the loopback link the worker's jobs report to, and the talk page
// server, and binds each worker job to one engine conversation through the receptionist's host. No
// LiveKit framework import: tokens and room control come from token.ts and runtime.ts.
//
// The caller on the page is the operator: one contact per receptionist,
// `deriveContactId(salt, "voice-local", "local-operator")`, assurance `claimed`.
import { fileURLToPath } from 'node:url';
import type { ContactRef } from '@cardea/conversation';
import type { TriedAssistant } from '../../../contracts/channel.js';
import type { CallOutcome, ConversationHost, ForwardTargetResolver } from '../../../contracts/index.js';
import { deriveContactId } from '../../../contracts/index.js';
import { serverRedisConfig, sipBridgeConfigBody, startSipBridge } from '../../channel/phone-sip/bridge.js';
import type { SipCallWiring, SipLine } from '../../channel/phone-sip/calls.js';
import type { SipControl } from '../../channel/phone-sip/control.js';
import type { SipBridgeSettings } from '../../channel/phone-sip/descriptor.js';
import type { LiveKitSettings } from './descriptor.js';
import { createLinkServer, type LinkServer, type RoomVoice } from './link.js';
import type { PhoneRooms, TalkLeg } from './phone.js';
import { rtcCaller } from './phone-leg.js';
import { createLiveKitRuntime, type LiveKitRuntime, roomServiceFor } from './runtime.js';
import type { VoiceLog } from './session.js';
import { livekitSipControl } from './sip-control.js';
import { LOCAL_SPEECH } from './speech-server.js';
import { type PairChild, type PairEnd, type PairHandle, startVoicePair } from './supervisor.js';
import { startTalkServer, type TalkServer, talkAssets } from './talk-server.js';
import { devKeys, mintTalkToken, serverKeysEnv, talkRoomName } from './token.js';

/** The server's default loopback signalling port; RTC over TCP and UDP use the next two. */
export const DEFAULT_SIGNAL_PORT = 7880;

/** The participant identity of the operator on the page. */
export const LOCAL_OPERATOR = 'local-operator';

/** A receptionist's SIP trunk line: its calls come to this pair through livekit-sip (PANT-3025). */
export interface LocalSip {
  destination?: SipCallWiring['destination'];
  line: SipLine;
  bridge: SipBridgeSettings;
  /** The host the trunk's callers talk to: the receptionist opened for its phone path. */
  host: ConversationHost;
  salt: string;
  targets: ForwardTargetResolver;
  labelOf?(targetId: string): string | undefined;
  /** For tests: the server's SIP API. The real one talks to this pair's server. */
  control?: SipControl;
}

export interface LocalVoiceOptions {
  roomVoice?(assistant: string | TriedAssistant): Promise<RoomVoice | undefined>;
  phone?: PhoneRooms;
  sip?: LocalSip;
  slug: string;
  /** The receptionist's host: every turn goes through its engine, guard, monitor and limits. */
  host: ConversationHost;
  /** The receptionist's contact-id salt. */
  salt: string;
  settings: LiveKitSettings;
  /** The livekit-server binary: the `serverBinary` setting or the pinned one under the home. */
  serverBinary: string;
  /**
   * The speech provider's key; it goes to the worker's environment only. With a speech server of your
   * own it is that server's key, or '' when it asks for none, and never the OpenAI key.
   */
  speechKey: string;
  labelOf?(targetId: string): string | undefined;
  /** The loopback signalling port; `port + 1` (TCP) and `port + 2` (UDP) carry the media. */
  port?: number;
  /**
   * The worker link's loopback port (PANT-3634); the talk page takes `linkPort + 1` and the worker's health
   * server `linkPort + 2`. Absent, the system picks all three.
   */
  linkPort?: number;
  /** The worker script; the compiled `worker.js` beside this file by default. */
  workerScript?: string;
  /** The Node binary that runs the worker; this process's by default. */
  nodeBinary?: string;
  log?: VoiceLog & { child?(child: PairChild, line: string): void };
  /** Each finished conversation's outcome. */
  onOutcome?(outcome: CallOutcome): void;
}

export interface LocalVoice {
  /** A one-time loopback link to the talk page, for a new room. */
  link(): string;
  /** Resolves when the server or the worker ends on its own, or after `stop`. */
  readonly ended: Promise<PairEnd>;
  stop(): Promise<void>;
}

/** The voice-local contact of the operator on the page. */
export function localVoiceContact(salt: string): ContactRef {
  return Object.freeze({ contactId: deriveContactId(salt, 'voice-local', LOCAL_OPERATOR), assurance: 'claimed' });
}

/**
 * livekit-server's configuration: loopback only, a fixed TCP and UDP port for media, no external IP lookup.
 * `extra` is appended as it is (the Redis block a SIP trunk needs).
 */
export function serverConfigBody(port: number, extra?: string): string {
  return [
    `port: ${port}`,
    'bind_addresses: ["127.0.0.1"]',
    'rtc:',
    `  tcp_port: ${port + 1}`,
    `  udp_port: ${port + 2}`,
    '  use_external_ip: false',
    '  node_ip: 127.0.0.1',
    ...(extra === undefined ? [] : [extra]),
  ].join('\n');
}

const quietLog: VoiceLog = { warn: () => {} };

export async function startLocalVoice(opts: LocalVoiceOptions): Promise<LocalVoice> {
  const log = opts.log ?? quietLog;
  const port = opts.port ?? DEFAULT_SIGNAL_PORT;
  const keys = devKeys();
  const contact = localVoiceContact(opts.salt);
  // `talkRoomName` names this receptionist's rooms; a job in any other room is not ours.
  const roomPrefix = `talk-${opts.slug}-`;

  const rooms = roomServiceFor(`http://127.0.0.1:${port}`, keys.apiKey, keys.apiSecret);
  const runtime: LiveKitRuntime = createLiveKitRuntime({
    rooms,
    timers: {
      setInterval: (fn, ms) => setInterval(fn, ms),
      clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
    },
    labelOf: opts.labelOf,
    log,
  });

  const warn = (error: unknown, msg: string): void => log.warn({ err: (error as Error).message }, msg);

  // One worker job is one room and one participant: one engine conversation.
  const jobs = new Set<Promise<void>>();
  // The Talk page's voice legs (PANT-3415) by room: told the session id, then the end.
  const legs = new Map<string, { bound(sessionId: string): void; finished(): void; trying?: TriedAssistant }>();
  const links: LinkServer = await createLinkServer({
    ...(opts.linkPort === undefined ? {} : { port: opts.linkPort }),
    onLink(link, room) {
      if (opts.phone && (room.startsWith('phone-') || room.startsWith('meet-'))) return opts.phone.accept(room, link);
      if (opts.sip && room.startsWith(opts.sip.line.roomPrefix)) return opts.sip.line.accept(room, link);
      if (!room.startsWith(roomPrefix)) {
        link.close();
        return;
      }
      const leg = legs.get(room);
      legs.delete(room);
      const job = (async () => {
        const trying = leg?.trying;
        const conversation = await opts.host.begin({
          channelSessionRef: room,
          contact,
          ...(trying === undefined ? {} : { trying }),
        });
        leg?.bound(conversation.sessionId);
        try {
          // Ordered on the same authenticated link as the greeting. No worker-wide state changes.
          const answering = trying ?? conversation.answeringAssistant;
          const voice = answering && (await opts.roomVoice?.(answering));
          if (voice) link.send({ t: 'voice', ...voice });
          runtime.bindLink(conversation.sessionId, link, room);
          await runtime.attach({ sessionId: conversation.sessionId, contact, conversation, onEvent: () => {} });
        } catch (error) {
          warn(error, 'a voice session could not be attached');
          link.close();
          const outcome = await conversation.finish({ by: 'caller_hung_up' });
          opts.onOutcome?.(outcome);
          return;
        }
        const session = runtime.session(conversation.sessionId);
        if (session === undefined) return;
        if (conversation.openingLine) session.greet(conversation.openingLine);
        const end = await session.done;
        // The worker closes its link after playing the final line. Keep the browser
        // and event journal open through playout, bounded even if the worker stalls.
        if (leg && end.by === 'engine' && link.isOpen()) {
          await new Promise<void>((resolve) => {
            const timeout = setTimeout(resolve, 16000);
            link.onClose(() => {
              clearTimeout(timeout);
              resolve();
            });
          });
        }
        const outcome = await conversation.finish(end.how);
        opts.onOutcome?.(outcome);
      })()
        .catch((error: unknown) => {
          warn(error, 'a voice session failed');
          link.close();
        })
        .finally(() => leg?.finished());
      jobs.add(job);
      void job.then(() => jobs.delete(job));
    },
  });

  // Session completion precedes the host's final transcript and outcome writes.
  // Drain those before the service closes this receptionist's store.
  async function drain() {
    for (const leg of legs.values()) leg.finished();
    legs.clear();
    await links.close();
    await runtime.dispose();
    await Promise.all(jobs);
  }

  const workerScript = opts.workerScript ?? fileURLToPath(new URL('./worker.js', import.meta.url));
  const wsUrl = `ws://127.0.0.1:${port}`;
  let pair: PairHandle;
  try {
    pair = await startVoicePair({
      server: {
        command: opts.serverBinary,
        args: ['--dev', '--config-body', serverConfigBody(port, opts.sip && serverRedisConfig(opts.sip.bridge))],
        env: { LIVEKIT_KEYS: serverKeysEnv(keys) },
      },
      worker: {
        command: opts.nodeBinary ?? process.execPath,
        args: [workerScript, 'start'],
        env: {
          ...(process.env.PATH === undefined ? {} : { PATH: process.env.PATH }),
          LIVEKIT_URL: wsUrl,
          LIVEKIT_API_KEY: keys.apiKey,
          LIVEKIT_API_SECRET: keys.apiSecret,
          CARDEA_VOICE_LINK_PORT: String(links.port),
          CARDEA_VOICE_LINK_KEY: links.key,
          ...(opts.linkPort === undefined ? {} : { CARDEA_VOICE_WORKER_PORT: String(opts.linkPort + 2) }),
          ...speechEnv(opts.settings, opts.speechKey),
          CARDEA_STT_MODEL: opts.settings.stt.model,
          CARDEA_TTS_MODEL: opts.settings.tts.model,
          CARDEA_TTS_VOICE: opts.settings.tts.voice,
          CARDEA_ENDPOINTING_MS: String(opts.settings.endpointingDelayMs),
        },
      },
      serverPort: port,
      ports: [port, port + 1],
      ...(opts.log?.child ? { log: opts.log.child } : {}),
    });
  } catch (error) {
    await drain();
    throw error;
  }

  let talk: TalkServer;
  try {
    talk = await startTalkServer({
      slug: opts.slug,
      ...(opts.linkPort === undefined ? {} : { port: opts.linkPort + 1 }),
      assets: talkAssets(),
      join: async (room) => ({
        serverUrl: wsUrl,
        accessToken: await mintTalkToken({ slug: opts.slug, room, identity: LOCAL_OPERATOR, keys }),
      }),
    });
  } catch (error) {
    await pair.stop();
    await drain();
    throw error;
  }

  const sip = opts.sip;
  let bridge: ReturnType<typeof startSipBridge> | undefined;
  if (sip) {
    try {
      if (sip.bridge.binary !== undefined) {
        bridge = startSipBridge(
          sip.bridge.binary,
          sipBridgeConfigBody(sip.bridge, { wsUrl, apiKey: keys.apiKey, apiSecret: keys.apiSecret }),
        );
        void bridge.ended.then((how) => log.warn({ slug: opts.slug }, how));
      }
      await sip.line.serve(sip.control ?? livekitSipControl(`http://127.0.0.1:${port}`, keys.apiKey, keys.apiSecret), {
        host: sip.host,
        destination: sip.destination,
        salt: sip.salt,
        targets: sip.targets,
        ...(sip.labelOf ? { labelOf: sip.labelOf } : {}),
        timers: {
          setInterval: (fn, ms) => setInterval(fn, ms),
          clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
        },
        log,
        ...(opts.onOutcome ? { onOutcome: opts.onOutcome } : {}),
      });
    } catch (error) {
      await bridge?.stop();
      await talk.close();
      await pair.stop();
      await drain();
      throw error;
    }
  }

  /** A new room for the Talk page's voice; the operator joins it as on the voice page. */
  const talkLeg = (trying?: TriedAssistant): TalkLeg => {
    const room = talkRoomName(opts.slug);
    let bound: (sessionId: string) => void = () => {};
    let finished: () => void = () => {};
    const session = new Promise<string>((resolve) => {
      bound = resolve;
    });
    const ended = new Promise<void>((resolve) => {
      finished = resolve;
    });
    legs.set(room, { bound, finished, ...(trying === undefined ? {} : { trying }) });
    return {
      join: rtcCaller(wsUrl, () => mintTalkToken({ slug: opts.slug, room, identity: LOCAL_OPERATOR, keys }), 16000),
      session,
      ended,
      cancel() {
        // A job that already began keeps its own end; one not yet begun never will.
        if (legs.delete(room)) finished();
      },
    };
  };

  const phone = opts.phone;
  if (phone) {
    const server = {
      talk: talkLeg,
      rooms,
      caller: (room: string) =>
        rtcCaller(wsUrl, () => mintTalkToken({ slug: opts.slug, room, identity: 'caller', keys })),
      page: async (room: string) => ({
        serverUrl: wsUrl,
        accessToken: await mintTalkToken({ slug: opts.slug, room, identity: 'caller', keys }),
      }),
    };
    phone.server = server;
    void pair.ended.then(() => {
      if (phone.server === server) delete phone.server;
    });
  }
  let stopping: Promise<void> | undefined;
  const stop = (): Promise<void> => {
    stopping ??= (async () => {
      // The worker goes first: its links close, so every live session ends and the drain returns.
      await talk.close();
      // The line ends its calls and removes its trunks while the server still answers.
      await sip?.line.close();
      await bridge?.stop();
      await pair.stop();
      await drain();
    })();
    return stopping;
  };

  return {
    link: () => talk.issue(talkRoomName(opts.slug)),
    ended: pair.ended,
    stop,
  };
}

/**
 * The worker's speech environment (PANT-3460). OpenAI: its key under the name the plugin reads. A speech
 * server of your own: its address and its own key, and no OPENAI_API_KEY at all, so nothing can reach OpenAI.
 */
export function speechEnv(settings: LiveKitSettings, speechKey: string): Record<string, string> {
  if (settings.stt.provider === LOCAL_SPEECH && settings.speechServer !== undefined)
    return { CARDEA_SPEECH_BASE_URL: settings.speechServer.baseUrl, CARDEA_SPEECH_KEY: speechKey };
  return { OPENAI_API_KEY: speechKey };
}
