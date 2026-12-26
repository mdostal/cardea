// Bandwidth's call language (BXML) and media stream on Plivo's desk (PANT-3026). Checked on 2026-12-21
// against https://dev.bandwidth.com/docs/voice/programmable-voice/ (bxml/startStream, bxml/stopStream,
// bxml/transfer, bxml/gather, bxml/redirect, webhooks/initiate, transferAnswer, transferComplete,
// gather, redirect, and the media stream messages).
//
// Bandwidth signs nothing: every callback carries HTTP Basic credentials, set on the voice application
// by `numbers.bandwidth` and on every verb Cardea returns. The password is derived from the account's
// client secret, so the channel and the numbers adapter agree on it without another field to type.
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { PublicRequest, PublicSocket } from '../../../contracts/public-routes.js';
import type { Dialect, Verbs } from '../phone-plivo/dialect.js';
import { escapeXml } from '../phone-plivo/protocol.js';

// Bandwidth streams the call's own 8 kHz mu-law both ways.
export const BANDWIDTH_CODECS = ['PCMU@8000h'] as const;
export type BandwidthCodec = (typeof BANDWIDTH_CODECS)[number];
export const BANDWIDTH_PRICES =
  'Bandwidth does not publish its US number prices: they are quoted on request by Bandwidth sales, so Cardea shows no price for its numbers. Bidirectional streaming is $0.004 a minute.';
/** The user name on every Bandwidth callback and on the stream's connection. */
export const CALLBACK_USER = 'cardea';
const STREAM = 'cardea';

/** The callback password for an account, derived from its client secret; 32 hex characters. */
export function callbackPassword(clientSecret: string | undefined) {
  if (!clientSecret) return;
  return createHmac('sha256', clientSecret).update('cardea bandwidth callbacks').digest('hex').slice(0, 32);
}

/** The password of an HTTP Basic header for `user`, or undefined. */
function basic(header: string | string[] | undefined, user: string) {
  if (typeof header !== 'string') return;
  const match = /^Basic ([A-Za-z0-9+/]+={0,2})$/.exec(header.trim());
  if (!match?.[1]) return;
  const text = Buffer.from(match[1], 'base64').toString();
  const colon = text.indexOf(':');
  if (colon < 0 || text.slice(0, colon) !== user) return;
  return text.slice(colon + 1);
}

/** Whether a request carries the account's callback credentials. */
export function authorized(req: PublicRequest, password: string | undefined) {
  const given = basic(req.headers.authorization, CALLBACK_USER);
  if (!password || given === undefined) return false;
  const a = createHmac('sha256', 'cardea').update(given).digest();
  const b = createHmac('sha256', 'cardea').update(password).digest();
  return timingSafeEqual(a, b);
}

/** The event each route takes; anything else on it is refused. */
const EVENTS: Readonly<Record<string, string>> = {
  voice: 'initiate',
  action: 'redirect',
  confirm: 'transferAnswer',
  accept: 'gather',
  result: 'transferComplete',
};

/**
 * Bandwidth's JSON callback in the desk's (Twilio's) names, once its credentials hold. A transfer
 * that ended any way but a hang-up after it was answered is not `completed`.
 */
export function bandwidthForm(req: PublicRequest, _base: string, password: string | undefined) {
  if (!req.rawBody || req.query || !authorized(req, password)) return;
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(req.rawBody.toString());
  } catch {
    return;
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return;
  if (body.eventType !== EVENTS[req.pathSuffix]) return;
  const text = (value: unknown) => (typeof value === 'string' && value ? value : undefined);
  const diversion = body.diversion && typeof body.diversion === 'object' ? (body.diversion as object) : {};
  const fields: Record<string, string | undefined> = {
    CallSid: text(body.callId),
    ParentCallSid: text(body.parentCallId),
    To: text(body.to),
    From: text(body.from),
    Digits: text(body.digits),
    ForwardedFrom: text((diversion as Record<string, unknown>).origTo),
    ...(body.eventType === 'transferComplete'
      ? { DialCallStatus: body.cause === 'hangup' ? 'completed' : (text(body.cause) ?? 'failed') }
      : {}),
  };
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(fields)) if (value !== undefined) params.set(name, value);
  if (params.has('CallSid')) return params;
}

// Bandwidth frames to the desk's own. Bandwidth has no marks: a checkpoint is answered once the audio
// sent before it has had time to play.
export function bandwidthSocket(socket: PublicSocket, callId: string, ticket: string): PublicSocket {
  let streamId: string | undefined;
  let deliver: ((text: string) => void) | undefined;
  let until = 0;
  const marks = new Set<ReturnType<typeof setTimeout>>();
  const forget = () => {
    for (const mark of marks) clearTimeout(mark);
    marks.clear();
  };
  socket.onClose(forget);
  return {
    close: (code) => socket.close(code),
    onClose: (cb) => socket.onClose(cb),
    isOpen: () => socket.isOpen(),
    onMessage(cb) {
      deliver = cb;
      socket.onMessage((text) => {
        try {
          const frame = JSON.parse(text);
          if (!streamId) {
            const meta = frame.metadata;
            const formats = Array.isArray(meta?.tracks)
              ? meta.tracks.map((t: { mediaFormat?: object }) => t.mediaFormat)
              : [];
            if (
              frame.eventType !== 'start' ||
              meta?.callId !== callId ||
              typeof meta.streamId !== 'string' ||
              !meta.streamId ||
              formats.some(
                (f: { encoding?: unknown; sampleRate?: unknown } | undefined) =>
                  (f?.encoding !== undefined && !/pcmu/i.test(String(f.encoding))) ||
                  (f?.sampleRate !== undefined && Number(f.sampleRate) !== 8000),
              )
            )
              return socket.close(1008);
            streamId = meta.streamId as string;
            return cb(
              JSON.stringify({ event: 'start', start: { callId, streamId }, extra_headers: `ticket=${ticket}` }),
            );
          }
          if (frame.eventType === 'media' && typeof frame.payload === 'string')
            return cb(
              JSON.stringify({
                event: 'media',
                streamId,
                media: { track: frame.track ?? 'inbound', payload: frame.payload },
              }),
            );
          if (frame.eventType === 'stop') return cb(JSON.stringify({ event: 'stop', streamId }));
          if (frame.eventType === 'start') socket.close(1008);
        } catch {
          socket.close(1008);
        }
      });
    },
    send(text) {
      const frame = JSON.parse(text);
      const now = Date.now();
      if (frame.event === 'playAudio') {
        // 8000 mu-law bytes are one second.
        until = Math.max(until, now) + Buffer.from(frame.media.payload, 'base64').length / 8;
        socket.send(
          JSON.stringify({
            eventType: 'playAudio',
            media: { contentType: 'audio/pcmu', payload: frame.media.payload },
          }),
        );
      } else if (frame.event === 'checkpoint') {
        const mark = setTimeout(
          () => {
            marks.delete(mark);
            deliver?.(JSON.stringify({ event: 'playedStream', streamId, name: frame.name }));
          },
          Math.max(0, until - now),
        );
        marks.add(mark);
      } else if (frame.event === 'clearAudio') {
        until = now;
        forget();
        socket.send(JSON.stringify({ eventType: 'clear' }));
      }
    },
  };
}

/** The verbs of one call, each callback carrying the account's credentials. */
export function bandwidthVerbs(password: string | undefined): Verbs {
  const creds = `username="${CALLBACK_USER}" password="${escapeXml(password ?? '')}"`;
  return {
    say: (text) => `<SpeakSentence>${text}</SpeakSentence>`,
    // BXML has no busy reject; an unanswerable call is hung up.
    busy: '<Hangup/>',
    // `wait` holds the call until the stream's socket closes; the redirect then asks what is next.
    afterStream: (url) =>
      `<StopStream name="${STREAM}" wait="true"/><Redirect redirectUrl="${url}" redirectMethod="POST" ${creds}/>`,
    redirect: (url) => `<Redirect redirectUrl="${url}" redirectMethod="POST" ${creds}/>`,
    // No `transferCallerId`: the operator sees the caller's own number.
    dial: ({ number, confirm, result, timeoutSeconds }) =>
      `<Transfer callTimeout="${timeoutSeconds}" transferCompleteUrl="${result}" transferCompleteMethod="POST" ${creds}><PhoneNumber transferAnswerUrl="${confirm}" transferAnswerMethod="POST" ${creds}>${number}</PhoneNumber></Transfer>`,
    whisper: ({ line, accept, timeoutSeconds }) =>
      `<Gather gatherUrl="${accept}" gatherMethod="POST" maxDigits="1" firstDigitTimeout="${timeoutSeconds}" ${creds}><SpeakSentence>${line}</SpeakSentence></Gather><Hangup/>`,
    // An empty response ends the operator leg's document, and the transfer bridges.
    proceed: '',
  };
}

export function bandwidth(codec: BandwidthCodec): Dialect {
  return {
    codec,
    form: bandwidthForm,
    // `c-` and two groups of hex, then a UUID.
    callId: /^c-[a-f\d]{8}-[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i,
    // The ticket is the stream's connection password, sent as HTTP Basic credentials on the socket.
    stream: (url, ticket) =>
      `<StartStream name="${STREAM}" mode="bidirectional" tracks="inbound" destination="${url}" destinationUsername="${CALLBACK_USER}" destinationPassword="${ticket}"/>`,
    ticket(req) {
      if (req.query) return;
      const ticket = basic(req.headers.authorization, CALLBACK_USER);
      if (ticket && /^[a-f\d]{48}$/.test(ticket)) return ticket;
    },
    socket: bandwidthSocket,
    verbs: bandwidthVerbs,
  };
}
