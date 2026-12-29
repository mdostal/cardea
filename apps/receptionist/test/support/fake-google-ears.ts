// A Google Live transcription on loopback (PANT-3672): takes the setup, then writes down the next line for each
// piece of audio that `hears` accepts: a guess, the words, and the end of the voice, in Google's own messages.
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { type WebSocket, WebSocketServer } from 'ws';

export interface FakeGoogleEars {
  url: string;
  /** The key each connection came with. */
  keys: (string | undefined)[];
  /** The media type of every piece of audio, and its samples as bytes. */
  audio: { mimeType: string; bytes: Buffer }[];
  /** Leaves the next connections without an answer to their setup, or closes them after it, one entry each. */
  trouble: ('silent' | 'closes')[];
  close(): Promise<void>;
}

export async function fakeGoogleEars(
  opts: {
    /** The next line said; none is written down when it gives none. */
    next?: () => string | undefined;
    hears?: (bytes: Buffer) => boolean;
    /** Refuses the connection with this HTTP status. */
    status?: number;
    /** Closes the socket after the setup, as Google does for a key it does not know. */
    closes?: readonly [code: number, reason: string];
  } = {},
): Promise<FakeGoogleEars> {
  const keys: FakeGoogleEars['keys'] = [];
  const audio: FakeGoogleEars['audio'] = [];
  const trouble: FakeGoogleEars['trouble'] = [];
  const next = opts.next ?? (() => 'I would like a meeting');
  const server = new WebSocketServer({
    port: 0,
    host: '127.0.0.1',
    verifyClient: (_info, done) => (opts.status === undefined ? done(true) : done(false, opts.status)),
  });
  await once(server, 'listening');
  server.on('connection', (socket: WebSocket, request) => {
    keys.push(request.headers['x-goog-api-key'] as string | undefined);
    const send = (message: object) => socket.send(JSON.stringify(message));
    socket.on('message', (data) => {
      const message = JSON.parse(data.toString());
      if (message.setup) {
        const now = trouble.shift();
        if (now === 'closes') return socket.close(1011, 'overloaded');
        if (now === 'silent') return;
        if (opts.closes) return socket.close(...opts.closes);
        return send({ setupComplete: {} });
      }
      const sent = message.realtimeInput.audio;
      const bytes = Buffer.from(sent.data, 'base64');
      audio.push({ mimeType: sent.mimeType, bytes });
      const line = (opts.hears?.(bytes) ?? true) ? next() : undefined;
      if (!line) return;
      send({ serverContent: {}, voiceActivity: { type: 'ACTIVITY_START' } });
      send({ serverContent: { interimInputTranscription: { text: line.split(' ')[0] } } });
      send({ serverContent: { inputTranscription: { text: line } } });
      send({ serverContent: {}, voiceActivity: { type: 'ACTIVITY_END' } });
    });
  });
  return {
    url: `ws://127.0.0.1:${(server.address() as AddressInfo).port}`,
    keys,
    audio,
    trouble,
    close: () =>
      new Promise((resolve) => {
        for (const client of server.clients) client.terminate();
        server.close(() => resolve());
      }),
  };
}
