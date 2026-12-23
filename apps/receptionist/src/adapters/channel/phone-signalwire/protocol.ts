import type { PublicRequest, PublicSocket } from '../../../contracts/public-routes.js';
import { mulaw8kToPcm16k, pcmToMulaw8k } from '../../voice-runtime/phone-audio.js';
import type { Dialect } from '../phone-plivo/dialect.js';
import { verifyTwilioRequest } from '../phone-twilio/signature.js';

export type Codec = 'PCMU@8000h' | 'L16@16000h';

export function signedForm(req: PublicRequest, base: string, key: string | undefined) {
  if (!req.rawBody || req.query) return;
  const params = new URLSearchParams(req.rawBody.toString());
  if (!params.size || new Set(params.keys()).size !== params.size) return;
  if (
    verifyTwilioRequest({
      url: base + req.path,
      params: Object.fromEntries(params),
      authToken: key,
      signatureHeader: req.headers['x-signalwire-signature'] ?? req.headers['x-twilio-signature'],
    })
  )
    return params;
}

// Adapt SignalWire frames to the existing 8 kHz speech bridge. L16 is network byte order.
export function streamSocket(socket: PublicSocket, codec: Codec, callId: string, ticket: string): PublicSocket {
  const linear = codec === 'L16@16000h';
  let streamSid: string | undefined;
  return {
    close: (code) => socket.close(code),
    onClose: (cb) => socket.onClose(cb),
    isOpen: () => socket.isOpen(),
    onMessage(cb) {
      socket.onMessage((text) => {
        try {
          const frame = JSON.parse(text);
          if (!streamSid) {
            if (frame.event === 'connected') return;
            const start = frame.start;
            const format = start?.mediaFormat;
            if (
              frame.event !== 'start' ||
              start?.callSid !== callId ||
              typeof start.streamSid !== 'string' ||
              !start.streamSid ||
              format?.channels !== 1 ||
              format.sampleRate !== (linear ? 16000 : 8000) ||
              format.encoding !== (linear ? 'audio/x-L16' : 'audio/x-mulaw')
            )
              return socket.close(1008);
            streamSid = start.streamSid;
            return cb(
              JSON.stringify({
                event: 'start',
                start: { callId, streamId: streamSid },
                extra_headers: `ticket=${ticket}`,
              }),
            );
          }
          if (frame.streamSid !== streamSid || frame.event === 'start') return socket.close(1008);
          if (frame.event === 'media' && linear) {
            const data = Buffer.from(frame.media.payload, 'base64');
            if (data.length % 2 || data.length > 32000) return socket.close(1008);
            frame.media.payload = pcmToMulaw8k(data.swap16(), 16000).toString('base64');
          }
          if (frame.event === 'mark')
            return cb(JSON.stringify({ event: 'playedStream', streamId: streamSid, name: frame.mark.name }));
          if (['media', 'dtmf', 'stop'].includes(frame.event)) cb(JSON.stringify({ ...frame, streamId: streamSid }));
        } catch {
          socket.close(1008);
        }
      });
    },
    send(text) {
      const frame = JSON.parse(text);
      if (frame.event === 'playAudio') {
        const bytes = Buffer.from(frame.media.payload, 'base64');
        const payload = (linear ? mulaw8kToPcm16k(bytes).swap16() : bytes).toString('base64');
        socket.send(JSON.stringify({ event: 'media', streamSid, media: { payload } }));
      } else if (frame.event === 'checkpoint')
        socket.send(JSON.stringify({ event: 'mark', streamSid, mark: { name: frame.name } }));
      else if (frame.event === 'clearAudio') socket.send(JSON.stringify({ event: 'clear', streamSid }));
    },
  };
}

export function signalWire(codec: Codec): Dialect {
  return {
    codec,
    form: signedForm,
    callId: /^[-a-f\d]{32,36}$/i,
    stream: (url, ticket) =>
      `<Connect><Stream url="${url}" codec="${codec}" authorizationBearerToken="${ticket}"/></Connect>`,
    ticket(req) {
      const header = req.headers.authorization;
      return typeof header === 'string' ? /^Bearer ([a-f\d]{48})$/.exec(header)?.[1] : undefined;
    },
    socket: (socket, callId, ticket) => streamSocket(socket, codec, callId, ticket),
  };
}
