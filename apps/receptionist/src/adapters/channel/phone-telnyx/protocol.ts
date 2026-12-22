import { createPublicKey, type KeyObject, verify } from 'node:crypto';
import type { PublicRequest, PublicSocket } from '../../../contracts/public-routes.js';
import type { Dialect } from '../phone-plivo/dialect.js';

// TeXML only transcodes the stream between PCMU and PCMA, so the stream carries the call's own
// 8 kHz mu-law both ways (L16 is a Call Control API option, not a TeXML one).
export const TELNYX_CODECS = ['PCMU@8000h'] as const;
export type TelnyxCodec = (typeof TELNYX_CODECS)[number];
export const TELNYX_TIER =
  'Telnyx says "This is an automated call generated on the Telnyx platform" before machine voice on Trial and Paid accounts. Its Verified tier (an identity check in the portal) removes the line.';
export const TELNYX_TRANSFER =
  'Telnyx charges $0.10 for each transfer, so every forwarded call costs $0.10 on top of the minutes.';
/** How old a signed request may be, as Telnyx's own libraries allow. */
const TOLERANCE_SECONDS = 300;
const SPKI_ED25519 = Buffer.from('302a300506032b6570032100', 'hex');

/** The account's public key, as Mission Control shows it (base64 of 32 bytes) or as a PEM. */
export function publicKey(text: string | undefined): KeyObject | undefined {
  if (!text) return;
  try {
    const raw = Buffer.from(text.trim(), 'base64');
    const key = /^[A-Za-z0-9+/]{43}=$/.test(text.trim())
      ? createPublicKey({ key: Buffer.concat([SPKI_ED25519, raw]), format: 'der', type: 'spki' })
      : createPublicKey(text);
    return key.asymmetricKeyType === 'ed25519' ? key : undefined;
  } catch {
    return;
  }
}

/** Telnyx signs `<telnyx-timestamp>|<payload>` with the account's Ed25519 key. */
export function signedBy(req: PublicRequest, payload: Buffer | string, key: string | undefined, now = Date.now()) {
  const timestamp = req.headers['telnyx-timestamp'];
  const signature = req.headers['telnyx-signature-ed25519'];
  if (typeof timestamp !== 'string' || !/^\d{1,12}$/.test(timestamp) || typeof signature !== 'string') return false;
  if (Math.abs(now / 1000 - Number(timestamp)) > TOLERANCE_SECONDS) return false;
  const pk = publicKey(key);
  const bytes = Buffer.from(signature, 'base64');
  if (!pk || bytes.length !== 64) return false;
  try {
    return verify(null, Buffer.concat([Buffer.from(`${timestamp}|`), Buffer.from(payload)]), pk, bytes);
  } catch {
    return false;
  }
}

export function telnyxForm(req: PublicRequest, _base: string, key: string | undefined) {
  if (!req.rawBody || req.query || !signedBy(req, req.rawBody, key)) return;
  const params = new URLSearchParams(req.rawBody.toString());
  if (params.size && new Set(params.keys()).size === params.size) return params;
}

// Telnyx frames to the desk's own: the stream is already 8 kHz mu-law, so only the envelope changes.
export function telnyxSocket(socket: PublicSocket, callId: string, ticket: string): PublicSocket {
  let streamId: string | undefined;
  return {
    close: (code) => socket.close(code),
    onClose: (cb) => socket.onClose(cb),
    isOpen: () => socket.isOpen(),
    onMessage(cb) {
      socket.onMessage((text) => {
        try {
          const frame = JSON.parse(text);
          if (!streamId) {
            if (frame.event === 'connected') return;
            const format = frame.start?.media_format;
            if (
              frame.event !== 'start' ||
              typeof frame.stream_id !== 'string' ||
              !frame.stream_id ||
              format?.encoding !== 'PCMU' ||
              Number(format.sample_rate) !== 8000 ||
              Number(format.channels ?? 1) !== 1
            )
              return socket.close(1008);
            streamId = frame.stream_id as string;
            return cb(
              JSON.stringify({ event: 'start', start: { callId, streamId }, extra_headers: `ticket=${ticket}` }),
            );
          }
          if (frame.event === 'error') return socket.close(1011);
          if (frame.stream_id !== streamId || frame.event === 'start') return socket.close(1008);
          if (frame.event === 'mark')
            return cb(JSON.stringify({ event: 'playedStream', streamId, name: frame.mark?.name }));
          if (['media', 'dtmf', 'stop'].includes(frame.event)) cb(JSON.stringify({ ...frame, streamId }));
        } catch {
          socket.close(1008);
        }
      });
    },
    send(text) {
      const frame = JSON.parse(text);
      if (frame.event === 'playAudio')
        socket.send(JSON.stringify({ event: 'media', media: { payload: frame.media.payload } }));
      else if (frame.event === 'checkpoint') socket.send(JSON.stringify({ event: 'mark', mark: { name: frame.name } }));
      else if (frame.event === 'clearAudio') socket.send(JSON.stringify({ event: 'clear' }));
    },
  };
}

export function telnyx(codec: TelnyxCodec): Dialect {
  return {
    codec,
    form: telnyxForm,
    // TeXML call ids are `v3:` call control ids; older ones are UUIDs.
    callId: /^(?:v3:[\w-]{8,200}|[-a-f\d]{32,36})$/i,
    // No bearer token on a Telnyx stream: the call's ticket rides in the signed URL.
    stream: (url, ticket) =>
      `<Connect><Stream url="${url}?ticket=${ticket}" bidirectionalMode="rtp" bidirectionalCodec="PCMU" bidirectionalSamplingRate="8000"/></Connect>`,
    ticket(req, url, key) {
      const ticket = /^ticket=([a-f\d]{48})$/.exec(req.query)?.[1];
      if (ticket && signedBy(req, url, key)) return ticket;
    },
    socket: telnyxSocket,
  };
}
