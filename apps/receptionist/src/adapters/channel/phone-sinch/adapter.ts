import { randomBytes } from 'node:crypto';
import type { ContactRef } from '@cardea/conversation';
import {
  calledLine,
  type ForwardResult,
  type LiveChannelAdapter,
  NEVER_SILENT_LINES,
  type RoutedAdapterInstance,
} from '../../../contracts/index.js';
import type { PublicHttpHandler, PublicResponse, PublicSocketHandler } from '../../../contracts/public-routes.js';
import { whisperLine } from '../../../phone/connect-whisper.js';
import { publicRoutePath } from '../../../public/route-grammar.js';
import {
  type Call,
  callerOf,
  connect,
  type Desk,
  failed,
  failedForward,
  full,
  type PlivoWiring,
  type Settings,
  speechOf,
  whoseCall,
} from '../phone-plivo/adapter.js';
import type { Speech } from '../phone-plivo/media.js';
import { calledE164, FORWARD_TEST_LINE } from '../phone-twilio/handlers.js';
import {
  bridge,
  CALLER,
  hangup,
  OPERATOR,
  operatorDial,
  type SinchEvent,
  type SinchVoice,
  say,
  sinchSocket,
  streamDial,
  svaml,
  verifiedEvent,
  webhook,
} from './protocol.js';

export const SINCH = 'channel.phone-sinch';

export interface SinchWiring extends PlivoWiring {
  /** Another receptionist's Sinch channel: every number of one Sinch service rings the same address (PANT-3521). */
  channelOf?(slug: string): Promise<object | undefined>;
  /** The Sinch account the line's number is on; `undefined` while numbers are not set up with Sinch. */
  sinch(): Promise<SinchVoice | undefined>;
}

/** A call on the Plivo call core, with the name of its current stream leg in the Sinch session. */
interface SinchCall extends Call {
  leg: string;
}

type Urls = { event: string; stream: string };
/** Takes a call another receptionist's channel checked and handed on, by channel instance. */
const takers = new WeakMap<object, (event: SinchEvent, urls: Urls) => Promise<PublicResponse>>();

const refused = { status: 403 };
const E164 = /^\+[1-9]\d{1,14}$/;
const international = (value: string | undefined) =>
  value && /^\+?[1-9]\d{1,14}$/.test(value) ? `+${value.replace(/^\+/, '')}` : '';
/** Answers that change nothing: they hang up the leg the webhook came from, which has ended already. */
const nothing = () => svaml({ commands: [hangup()] });

/**
 * The phone line on Sinch Voice API v2. Sinch has no way to redirect a call when its stream ends,
 * so the call is a session of legs: the caller's leg sits in one bridge, the receptionist's stream
 * is dialled into it, and when the stream ends the operator's leg is dialled the same way. Every
 * leg reports its end to the `event` route, which answers with what comes next. A stream that drops
 * ends its leg, and the caller's leg is hung up after it: Sinch streams never reconnect.
 */
export function sinchChannel(settings: Settings, wiring: SinchWiring, speech: Speech) {
  const calls = new Map<string, SinchCall>();
  const self: Desk = { settings, wiring, speech, host: wiring.host, calls, failed: new Map(), draining: false };
  /** Sessions the operator took, so the end of either leg hangs up the other; forgotten after four hours. */
  const bridged = new Map<string, number>();
  const bySession = (session: string) => [...calls.values()].find((c) => c.live?.sessionId === session);
  const by = (call: Call) => (call.operator ? 'operator' : 'model');

  const http: PublicHttpHandler = async (req) => {
    const base = (await wiring.publicBaseUrl())?.replace(/\/+$/, '');
    if (!base?.startsWith('https://')) return refused;
    let sinch: SinchVoice | undefined;
    let secret: string | undefined;
    try {
      sinch = await wiring.sinch();
      secret = await sinch?.serviceSecret();
    } catch {
      return refused;
    }
    if (!sinch) return refused;
    const event = verifiedEvent(req, base, sinch.serviceId, secret, wiring.clock.now());
    if (!event) return refused;
    const urlsOf = (routeId: string): Urls => ({
      event: base + publicRoutePath('http', routeId, 'event'),
      stream: base.replace(/^https:/, 'wss:') + publicRoutePath('ws', routeId, 'media'),
    });
    const urls = urlsOf(req.routeId);
    if (req.pathSuffix === 'voice') {
      if (event.event !== 'call.incoming') return nothing();
      const whose = await whoseCall(self, calledE164(event.call.to?.phone?.number));
      if (typeof whose !== 'object') return whose === 'own' ? incoming(event, urls) : refused;
      // The number is another receptionist's on the same service: its own channel takes the call from here on.
      const other = await wiring.channelOf?.(whose.slug).catch(() => undefined);
      const take = other === undefined ? undefined : takers.get(other);
      if (take === undefined || whose.routeId === undefined) return svaml({ commands: [hangup()] });
      return take(event, urlsOf(whose.routeId));
    }
    const id = event.call.sessionId;
    const leg = event.call.callName;
    const current = calls.get(id);
    // Says a fixed line on the caller's leg and hangs it up; Sinch's own voice says it.
    const sayAndEnd = async (line: string) => {
      const said = await sinch.patchCall(id, CALLER, [say(line), hangup()]).catch(() => false);
      return svaml({ commands: [said ? hangup() : hangup(CALLER)] });
    };

    if (event.event === 'call.webhook.stream.ended') {
      // The stream closed on a failure: say so with the carrier's own voice before hanging up (PANT-2780).
      if (self.failed.delete(id)) return sayAndEnd(NEVER_SILENT_LINES.speechFailure);
      if (current && leg !== current.leg) return nothing();
      const own = current === undefined ? undefined : (calledLine(current.contact) ?? settings.numberE164);
      if (current?.phase !== 'forward' || !current.target || !own) return svaml({ commands: [hangup(CALLER)] });
      current.phase = 'dialling';
      const target = await wiring.forwardTargets.resolve(current.target);
      if (!target || !E164.test(target.e164) || calls.get(id) !== current) {
        await current.finish({ by: 'engine' });
        return svaml({ commands: [hangup(CALLER)] });
      }
      clearTimeout(current.timer);
      current.dialled = target.e164;
      current.timer = setTimeout(() => void current.finish({ by: 'caller_hung_up' }), 14400000);
      wiring.reports?.forwardAttempted(current.live?.sessionId ?? '', target.id, by(current));
      // The operator's phone shows the line's own number: Sinch places the leg from it.
      const whisper = whisperLine(current.live?.callerStated?.());
      return svaml({ commands: [operatorDial(own, target.e164, whisper, urls.event)] });
    }

    if (event.event === 'call.webhook.operator.accept') {
      if (leg !== OPERATOR || current?.phase !== 'dialling' || !current.target || current.accepted) return nothing();
      if (event.menu?.input !== undefined && event.menu.input !== '1') return nothing();
      current.accepted = true;
      remember(id);
      wiring.reports?.forwardResult(current.live?.sessionId ?? '', current.target, 'yes');
      await current.finish({
        by: 'forward_result',
        result: { mode: 'cold', targetId: current.target, reached: 'yes', by: by(current) },
      });
      return svaml({ commands: [bridge()] });
    }

    if (event.event === 'call.webhook.operator.ended') {
      if (leg !== OPERATOR) return nothing();
      // The operator hung up after talking: the caller's leg goes too.
      if (bridged.delete(id)) return svaml({ commands: [hangup(CALLER)] });
      if (current?.phase !== 'dialling' || !current.target) return nothing();
      wiring.reports?.forwardResult(current.live?.sessionId ?? '', current.target, 'no');
      const result: ForwardResult = { mode: 'cold', targetId: current.target, reached: 'no', by: by(current) };
      // Nobody took it: the caller is told and asked for a message, on a new stream that can only take
      // one (S11.16, PANT-3090). Its outcome is `message_taken` why `forward_failed`.
      clearTimeout(current.timer);
      current.settle(result);
      let line: string | undefined;
      try {
        line = await wiring.openingLine('message_only', current.contact);
      } catch {
        line = undefined;
      }
      if (!line || !self.host || calls.get(id) !== current) {
        await current.finish(failedForward(current));
        return sayAndEnd(NEVER_SILENT_LINES.failure);
      }
      current.mode = 'message_only';
      current.greeting = line;
      current.ticket = randomBytes(24).toString('hex');
      current.phase = 'waiting';
      current.leg = 'message';
      delete current.socket;
      current.timer = setTimeout(() => void current.finish(failedForward(current)), 60000);
      return svaml({ commands: [streamDial(current.leg, urls.stream, current.ticket, urls.event)] });
    }

    if (event.event === 'call.webhook.caller.ended') {
      if (leg !== CALLER) return nothing();
      if (bridged.delete(id)) return svaml({ commands: [hangup(OPERATOR)] });
      if (!current) return nothing();
      if (current.phase === 'dialling' && current.target) {
        // The caller left while the operator's phone rang: nobody is reached, and nobody is left to ask.
        wiring.reports?.forwardResult(current.live?.sessionId ?? '', current.target, 'no');
        await current.finish({
          by: 'forward_result',
          result: { mode: 'cold', targetId: current.target, reached: 'no', by: by(current) },
        });
        return svaml({ commands: [hangup(OPERATOR)] });
      }
      // A live stream ends its session when its socket closes; anything else ends here.
      if (current.phase === 'talking' && current.socket?.isOpen()) current.socket.close(1000);
      else await current.finish(current.mode === 'screen' ? { by: 'caller_hung_up' } : failedForward(current));
      return svaml({ commands: [hangup(current.leg)] });
    }
    return nothing();
  };

  function remember(id: string) {
    const now = wiring.clock.now();
    for (const [key, expires] of bridged) if (expires <= now) bridged.delete(key);
    if (bridged.size < 100) bridged.set(id, now + 14400000);
  }

  async function incoming(event: SinchEvent, urls: Urls): Promise<PublicResponse> {
    const id = event.call.sessionId;
    const busy = svaml({ commands: [hangup()] });
    if (calls.has(id) || full(self)) return busy;
    const line = calledE164(event.call.to?.phone?.number);
    if (line === undefined) return refused;
    const from = international(event.call.from?.phone?.number);
    // The operator's forwarding test of an old line, come back through it (s11-one-phone).
    if (wiring.forwardTestArrived !== undefined) {
      const test = await wiring.forwardTestArrived({ from }).catch(() => false);
      if (test) return svaml({ commands: [{ command: 'answer' }, say(FORWARD_TEST_LINE), hangup()] });
    }
    let greeting: string | undefined;
    let contact: ContactRef;
    try {
      if (await wiring.recordingAnnouncement?.()) return busy;
      // The caller's assistant is picked before the greeting, and the call's voice is that assistant's (PANT-3386).
      contact = await callerOf(self, from, id, line);
      greeting = await wiring.openingLine('screen', contact);
    } catch {
      return busy;
    }
    const voice = await speechOf(self, contact);
    if (full(self) || calls.has(id)) return busy;
    const ticket = randomBytes(24).toString('hex');
    let settle!: Call['settle'];
    const result = new Promise<ForwardResult>((resolve) => {
      settle = resolve;
    });
    let finishing: Promise<void> | undefined;
    const call: SinchCall = {
      id,
      from,
      contact,
      desk: self,
      owner: self,
      // Sinch has nothing to say a greeting before a stream; the call's voice says it on the stream.
      speech: { ...voice, greets: true },
      greeting,
      ticket,
      leg: 'agent',
      phase: 'waiting',
      mode: 'screen',
      release: wiring.runtime.hold(),
      result,
      settle,
      timer: setTimeout(() => void call.finish({ by: 'caller_hung_up' }), 60000),
      finish(how) {
        finishing ??= (async () => {
          call.phase = 'ending';
          clearTimeout(call.timer);
          call.settle(
            how.by === 'forward_result' ? how.result : { mode: 'cold', targetId: call.target ?? '', reached: 'no' },
          );
          try {
            await call.live?.finish(how);
          } catch {
            wiring.log?.warn({}, 'Sinch call outcome failed');
          } finally {
            calls.delete(id);
            call.release();
          }
        })();
        return finishing;
      },
    };
    calls.set(id, call);
    return svaml({
      callName: CALLER,
      commands: [{ command: 'answer' }, bridge(), streamDial(call.leg, urls.stream, ticket, urls.event)],
      events: { onHangup: [webhook('caller.ended', urls.event)] },
    });
  }

  // The ticket comes back on the stream's first message, so the socket finds its call itself.
  const media: PublicSocketHandler = (raw) => {
    const timer = setTimeout(() => raw.close(1008), 5000);
    raw.onClose(() => clearTimeout(timer));
    const socket = sinchSocket(
      raw,
      (ticket) => [...calls.values()].find((c) => c.phase === 'waiting' && c.ticket === ticket)?.id,
    );
    socket.onMessage((text) => {
      clearTimeout(timer);
      try {
        const frame = JSON.parse(text);
        const call = calls.get(frame.start?.callId);
        if (
          frame.event !== 'start' ||
          !call ||
          call.phase !== 'waiting' ||
          frame.extra_headers !== `ticket=${call.ticket}` ||
          typeof frame.start.streamId !== 'string' ||
          !frame.start.streamId
        )
          return socket.close(1008);
        clearTimeout(call.timer);
        call.phase = 'talking';
        call.socket = socket;
        void connect(call, socket, frame.start.streamId).catch(() => {
          failed(call);
          socket.close(1011);
          void call.finish(call.mode === 'screen' ? { by: 'engine' } : failedForward(call));
        });
      } catch {
        socket.close(1008);
      }
    });
  };

  const channel: LiveChannelAdapter &
    RoutedAdapterInstance & {
      forwardNow: NonNullable<LiveChannelAdapter['forwardNow']>;
      activeCalls(): number;
      refuse(): void;
      stop(): Promise<void>;
    } = {
    traits: { kind: 'live', features: ['audio', 'dtmf'] },
    routeHandlers: { http: { voice: http, event: http }, ws: { media } },
    activeCalls: () => calls.size,
    refuse() {
      self.draining = true;
    },
    async stop() {
      self.draining = true;
      await Promise.all(
        [...calls.values()].map((c) => {
          c.socket?.close(1001);
          return c.finish({ by: 'caller_hung_up' });
        }),
      );
    },
    async run(host, signal) {
      self.host = host;
      if (!signal.aborted)
        await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
      await channel.stop();
    },
    async dispose() {
      await channel.stop();
      await wiring.close?.();
    },
    async forwardNow(session, targetId, opts) {
      const call = bySession(session);
      if (call?.phase !== 'talking' || !(await wiring.forwardTargets.resolve(targetId)))
        throw new Error('No live Sinch call or configured target');
      call.operator = targetId;
      try {
        await wiring.runtime.handOff(session, targetId, opts);
      } catch (error) {
        delete call.operator;
        throw error;
      }
    },
    async forward(session, target, mode) {
      const call = bySession(session);
      if (!call || mode !== 'cold' || call.target !== target.id) throw new Error('No matching Sinch handoff');
      return call.result;
    },
  };
  takers.set(channel, incoming);
  wiring.opened?.(channel);
  return channel;
}
