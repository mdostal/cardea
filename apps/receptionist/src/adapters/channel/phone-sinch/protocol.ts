// Sinch Voice API v2 for the phone channel: the webhook signature, the SVAML the channel answers
// with, and the stream socket adapted to the Plivo media bridge. Everything in a webhook or on the
// stream comes from outside and is data; nothing is trusted before the signature has been checked.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { PublicRequest, PublicSocket } from '../../../contracts/public-routes.js';
import { muLawDecodeSample } from '../../../room-sound/pcm.js';
import { pcmToMulaw8k } from '../../voice-runtime/phone-audio.js';

/** What the channel needs from the Sinch account: the numbers adapter gives it (`numbers.sinch`). */
export interface SinchVoice {
  /** The Voice service that owns the number and signs its webhooks. */
  serviceId: string;
  /** The service's signing secret, base64 as Sinch gives it; `undefined` when it cannot be read. */
  serviceSecret(): Promise<string | undefined>;
  /** Runs SVAML commands on one live leg of a session; false when Sinch did not take them. */
  patchCall(sessionId: string, callName: string, commands: readonly object[]): Promise<boolean>;
}

/** How far a webhook's `x-timestamp` may be from now. */
export const SINCH_CLOCK_SKEW_MS = 5 * 60_000;

export interface SignedParts {
  body: Buffer;
  contentType: string;
  timestamp: string;
  path: string;
}

/** Base64(HMAC-SHA256(base64-decoded secret, the canonical POST string)), as Sinch signs webhooks. */
export function sinchSignature(secret: string, parts: SignedParts): string {
  // MD5 is the Content-MD5 field of Sinch's own canonical string; the provider defines it. The signature
  // is the HMAC-SHA256 two lines down, so MD5 guards nothing here by itself.
  const md5 = parts.body.length ? createHash('md5').update(parts.body).digest('base64') : '';
  const canonical = `POST\n${md5}\n${parts.contentType}\nx-timestamp:${parts.timestamp}\n${parts.path}`;
  return createHmac('sha256', Buffer.from(secret, 'base64')).update(canonical, 'utf8').digest('base64');
}

export interface SinchEvent {
  event: string;
  call: {
    callId: string;
    sessionId: string;
    serviceId?: string;
    callName?: string;
    from?: { phone?: { number?: string } };
    to?: { phone?: { number?: string } };
  };
  menu?: { input?: string };
}

const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/i;
const header = (req: PublicRequest, name: string) => {
  const value = req.headers[name];
  return typeof value === 'string' ? value : undefined;
};

/**
 * The webhook's event when its signature is the service's, its timestamp is fresh and it names a
 * call by ids of the shape Sinch uses; otherwise `undefined`.
 */
export function verifiedEvent(
  req: PublicRequest,
  base: string,
  serviceId: string,
  secret: string | undefined,
  now: number,
): SinchEvent | undefined {
  if (!secret || !req.rawBody || req.query) return;
  const timestamp = header(req, 'x-timestamp');
  const auth = header(req, 'authorization');
  const prefix = `service ${serviceId}:`;
  if (!timestamp || !auth?.startsWith(prefix)) return;
  const at = Date.parse(timestamp);
  if (!Number.isFinite(at) || Math.abs(now - at) > SINCH_CLOCK_SKEW_MS) return;
  const expected = Buffer.from(
    sinchSignature(secret, {
      body: req.rawBody,
      contentType: header(req, 'content-type') ?? '',
      timestamp,
      path: new URL(base + req.path).pathname,
    }),
  );
  const given = Buffer.from(auth.slice(prefix.length));
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return;
  let body: unknown;
  try {
    body = JSON.parse(req.rawBody.toString('utf8'));
  } catch {
    return;
  }
  const event = body as Partial<SinchEvent> | null;
  const call = event?.call;
  if (
    typeof event?.event !== 'string' ||
    typeof call !== 'object' ||
    call === null ||
    typeof call.callId !== 'string' ||
    typeof call.sessionId !== 'string' ||
    !ULID.test(call.callId) ||
    !ULID.test(call.sessionId) ||
    (call.serviceId !== undefined && call.serviceId !== serviceId)
  )
    return;
  return event as SinchEvent;
}

// SVAML. Sinch's own voice says the fixed lines; the receptionist's voice is on the stream.
const VOICE = 'Emma_3';
/** The bridge the caller, the receptionist's stream and the operator meet in. */
export const BRIDGE = 'desk';
export const CALLER = 'caller';
export const OPERATOR = 'operator';

export const say = (text: string) => ({
  command: 'messages',
  messages: [{ type: 'SAY', say: { text: text.slice(0, 600), voiceName: VOICE } }],
});
export const hangup = (callName?: string) => ({ command: 'hangup', ...(callName ? { callName } : {}) });
export const bridge = (callName?: string) => ({
  command: 'bridgeCall',
  bridgeName: BRIDGE,
  ...(callName ? { callName } : {}),
});
export const webhook = (name: string, url: string) => ({ command: 'webhook', webhookName: name, url });
const ended = (name: string, url: string) => {
  const report = [webhook(name, url)];
  return { onHangup: report, onTimeout: report, onBusy: report, onReject: report, onFailure: report };
};

/** A leg to the receptionist's stream; its ticket comes back on the socket's `connect` message. */
export function streamDial(callName: string, endpoint: string, ticket: string, eventUrl: string) {
  return {
    command: 'dial',
    callName,
    to: {
      type: 'STREAM',
      stream: {
        endpoint,
        streamOptions: { version: 1, codec: 'PCM', sampleRate: 8000 },
        callHeaders: [{ key: 'ticket', value: ticket }],
      },
    },
    dialTimeoutDurationSeconds: 10,
    events: { ...ended('stream.ended', eventUrl), onAnswer: [bridge()] },
  };
}

/**
 * The operator's leg: on answer it names the caller and waits for 1, which reports the accept;
 * anything else, or nothing, hangs up. Every end of the leg is reported.
 */
export function operatorDial(from: string, to: string, whisper: string, eventUrl: string) {
  return {
    command: 'dial',
    callName: OPERATOR,
    from: { type: 'PHONE', phone: { number: from } },
    to: { type: 'PHONE', phone: { number: to } },
    dialTimeoutDurationSeconds: 25,
    events: {
      ...ended('operator.ended', eventUrl),
      onAnswer: [
        {
          command: 'menu',
          startMenu: 'whisper',
          menus: {
            whisper: {
              prompt: { allowBargeIn: true, messages: say(whisper).messages },
              inputTimeoutDurationSeconds: 6,
              repeatCount: 1,
              maximumInputLength: 1,
              inputMethods: ['DTMF'],
              // The answer to the accept webhook joins the bridge, or hangs up when it came too late.
              matches: { '1': [webhook('operator.accept', eventUrl)] },
              onFailure: [hangup()],
            },
          },
        },
      ],
    },
  };
}

/** A JSON SVAML answer. */
export const svaml = (body: object) => ({
  status: 200,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

/** Sinch closes a stream that hears nothing from us for a minute. */
const HEARTBEAT_MS = 30_000;
/** At most one second of 8 kHz 16-bit audio in a frame. */
const MAX_FRAME_BYTES = 16_000;

/**
 * Adapts a Sinch stream to the frames the Plivo media bridge speaks. Sinch opens with a `connect`
 * message; `find` names the call its ticket belongs to, and the socket answers or rejects. Audio is
 * raw 16-bit little-endian PCM at 8 kHz both ways. Sinch has no playback marks, so a checkpoint is
 * reported once the audio sent before it has had time to play; a clear reports it at once.
 */
export function sinchSocket(socket: PublicSocket, find: (ticket: string) => string | undefined): PublicSocket {
  let streamId: string | undefined;
  let downstream: ((text: string) => void) | undefined;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let playedUntil = 0;
  const checkpoints = new Map<string, ReturnType<typeof setTimeout>>();
  const pass = (frame: object) => downstream?.(JSON.stringify(frame));
  const played = (name: string) => {
    clearTimeout(checkpoints.get(name));
    checkpoints.delete(name);
    pass({ event: 'playedStream', streamId, name });
  };
  const stop = () => {
    clearInterval(heartbeat);
    for (const timer of checkpoints.values()) clearTimeout(timer);
    checkpoints.clear();
  };
  socket.onClose(stop);

  const text = (raw: string) => {
    let frame: { command?: unknown; callId?: unknown; codec?: unknown; sampleRate?: unknown; callHeaders?: unknown };
    try {
      frame = JSON.parse(raw);
    } catch {
      return socket.close(1008);
    }
    if (streamId === undefined) {
      const headers = Array.isArray(frame.callHeaders) ? frame.callHeaders : [];
      const ticket = headers.find((h) => h?.key === 'ticket')?.value;
      const callId = typeof ticket === 'string' ? find(ticket) : undefined;
      if (
        frame.command !== 'connect' ||
        frame.codec !== 'PCM' ||
        frame.sampleRate !== 8000 ||
        typeof frame.callId !== 'string' ||
        !frame.callId ||
        callId === undefined
      ) {
        socket.send(JSON.stringify({ command: 'reject' }));
        return socket.close(1008);
      }
      streamId = frame.callId;
      socket.send(JSON.stringify({ command: 'answer' }));
      heartbeat = setInterval(() => socket.send(JSON.stringify({ command: 'heartbeat' })), HEARTBEAT_MS);
      heartbeat.unref?.();
      return pass({ event: 'start', start: { callId, streamId }, extra_headers: `ticket=${ticket}` });
    }
    if (frame.command === 'dtmf') {
      const sequence = (frame as { sequence?: unknown }).sequence;
      if (typeof sequence !== 'string' || !/^[0-9*#A-D]{1,8}$/.test(sequence)) return socket.close(1008);
      for (const digit of sequence) pass({ event: 'dtmf', streamId, dtmf: { digit } });
    }
  };
  const binary = (data: Buffer) => {
    if (streamId === undefined || data.length === 0 || data.length % 2 || data.length > MAX_FRAME_BYTES)
      return socket.close(1008);
    pass({
      event: 'media',
      streamId,
      media: { track: 'inbound', payload: pcmToMulaw8k(data, 8000).toString('base64') },
    });
  };

  return {
    close: (code) => socket.close(code),
    onClose: (cb) => socket.onClose(cb),
    isOpen: () => socket.isOpen(),
    onMessage(cb) {
      const first = downstream === undefined;
      downstream = cb;
      if (!first) return;
      // Binary first: a frame kept from before must not reach a socket that takes only text.
      socket.onBinary?.(binary);
      socket.onMessage(text);
    },
    send(raw) {
      const frame = JSON.parse(raw);
      const now = Date.now();
      if (frame.event === 'playAudio') {
        const mulaw = Buffer.from(frame.media.payload, 'base64');
        const pcm = Buffer.alloc(mulaw.length * 2);
        for (let i = 0; i < mulaw.length; i++) pcm.writeInt16LE(muLawDecodeSample(mulaw[i] as number), i * 2);
        socket.sendBinary?.(pcm);
        playedUntil = Math.max(playedUntil, now) + mulaw.length / 8;
      } else if (frame.event === 'checkpoint') {
        const name = String(frame.name);
        checkpoints.set(
          name,
          setTimeout(() => played(name), Math.max(0, playedUntil - now)),
        );
      } else if (frame.event === 'clearAudio') {
        socket.send(JSON.stringify({ command: 'clear' }));
        playedUntil = now;
        for (const name of [...checkpoints.keys()]) played(name);
      }
    },
  };
}
