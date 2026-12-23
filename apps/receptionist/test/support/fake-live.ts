// A fake Gemini Live server and a fake Plivo media stream (PANT-2921). Test-only; nothing here calls
// Google, Plivo or a speech provider.
//
// The fake server speaks the `BidiGenerateContent` wire protocol from scripts: `setup` and
// `setupComplete`, `realtimeInput`, `serverContent` with audio, `outputTranscription`,
// `inputTranscription`, `interrupted`, `turnComplete` and `generationComplete`, `toolCall` and
// `toolCallCancellation`, `usageMetadata`, and `goAway`. A reply's transcript can be scripted to
// arrive ahead of its audio, behind it, with it, or never. Frames travel in memory, one microtask
// apart, so a test drives everything on a fake clock; `listenFakeLive` serves the same server on a
// real `ws` socket on 127.0.0.1 for the one test of Cardea's own socket.
//
// Audio is a "voice book": every utterance (a Live reply or a TTS line) is a constant tone at its own
// level, 70 ms a letter, so the phone side can tell from the mu-law bytes it was sent which utterance
// it heard and how much of it, whatever the resampling in between.
import { type AddressInfo, createServer } from 'node:net';
import { WebSocketServer } from 'ws';
import type { RelayTimers } from '../../src/adapters/voice-runtime/carrier-speech/session.js';
import type { LiveConnect, LiveSocket, MediaSocket } from '../../src/adapters/voice-runtime/gemini-live/session.js';
import { linearToMulaw, mulawToLinear } from '../../src/adapters/voice-runtime/phone-audio.js';

/** How long the fake voice takes per letter: slower than the gate's 50 ms, like real speech. */
export const FAKE_MS_PER_CHAR = 70;
const SAMPLES_24K_PER_CHAR = (24000 * FAKE_MS_PER_CHAR) / 1000;
const MULAW_PER_CHAR = (8000 * FAKE_MS_PER_CHAR) / 1000;

// ---- The voice book ---------------------------------------------------------------------------

export interface VoiceBook {
  /** 24 kHz 16-bit PCM of `text`: its own level, 70 ms a letter. */
  pcm24k(text: string): Buffer;
  /** The same as a WAV file, as a TTS adapter gives it. */
  wav(text: string): Buffer;
  /** The same as 8 kHz mu-law, as a phone speaker gives it. */
  mulaw(text: string): Buffer;
  /** Bytes of phone audio `text` takes. */
  mulawBytes(text: string): number;
  /** The utterances in a run of phone audio, with how many of their bytes it holds. */
  decode(bytes: Buffer): { text: string; bytes: number }[];
}

export function createVoiceBook(): VoiceBook {
  // Levels whose mu-law code comes back the same, loud enough to be far from silence.
  const codes: number[] = [];
  for (let code = 0x01; code < 0x70; code++) if (linearToMulaw(mulawToLinear(code)) === code) codes.push(code);
  for (let code = 0x81; code < 0xf0; code++) if (linearToMulaw(mulawToLinear(code)) === code) codes.push(code);
  const byText = new Map<string, number>();
  const byCode = new Map<number, string>();
  const codeOf = (text: string): number => {
    let code = byText.get(text);
    if (code === undefined) {
      code = codes[byText.size];
      if (code === undefined) throw new Error('the voice book is full');
      byText.set(text, code);
      byCode.set(code, text);
    }
    return code;
  };
  const pcm24k = (text: string): Buffer => {
    const level = mulawToLinear(codeOf(text));
    const samples = text.length * SAMPLES_24K_PER_CHAR;
    const out = Buffer.alloc(samples * 2);
    for (let i = 0; i < samples; i++) out.writeInt16LE(level, i * 2);
    return out;
  };
  return {
    pcm24k,
    wav(text) {
      const data = pcm24k(text);
      const header = Buffer.alloc(44);
      header.write('RIFF', 0, 'ascii');
      header.writeUInt32LE(36 + data.length, 4);
      header.write('WAVE', 8, 'ascii');
      header.write('fmt ', 12, 'ascii');
      header.writeUInt32LE(16, 16);
      header.writeUInt16LE(1, 20);
      header.writeUInt16LE(1, 22);
      header.writeUInt32LE(24000, 24);
      header.writeUInt32LE(48000, 28);
      header.writeUInt16LE(2, 32);
      header.writeUInt16LE(16, 34);
      header.write('data', 36, 'ascii');
      header.writeUInt32LE(data.length, 40);
      return Buffer.concat([header, data]);
    },
    mulaw: (text) => Buffer.alloc(text.length * MULAW_PER_CHAR, codeOf(text)),
    mulawBytes: (text) => text.length * MULAW_PER_CHAR,
    decode(bytes) {
      const runs: { text: string; bytes: number }[] = [];
      for (const byte of bytes) {
        const text = byCode.get(byte) ?? '?';
        const last = runs.at(-1);
        if (last && last.text === text) last.bytes++;
        else runs.push({ text, bytes: 1 });
      }
      return runs;
    },
  };
}

// ---- Timers on the fake clock -----------------------------------------------------------------

/** One-shot timers over the interval timers the runtime uses. */
export function laterOf(timers: RelayTimers): (ms: number, fn: () => void) => () => void {
  return (ms, fn) => {
    const handle = timers.setInterval(
      () => {
        timers.clearInterval(handle);
        fn();
      },
      Math.max(1, ms),
    );
    return () => timers.clearInterval(handle);
  };
}

// ---- The fake Plivo media stream --------------------------------------------------------------

export interface FakePhone {
  /** The runtime's end of the stream. */
  readonly socket: MediaSocket;
  readonly streamId: string;
  /** Every frame the runtime sent, with the fake time it was sent at. */
  readonly sent: { at: number; frame: { event: string; media?: { payload: string } } }[];
  closeCode: number | undefined;
  /** The caller's voice: a frame of inbound mu-law (20 ms of silence when no bytes are given). */
  talk(bytes?: Buffer): void;
  dtmf(digit: string): void;
  hangUp(): void;
  /** The phone audio sent, in order, and when each `clearAudio` came. */
  played(): Buffer;
  clears(): number[];
  /** Bytes of playAudio sent after fake time `at`. */
  playedAfter(at: number): Buffer;
  /** The utterances the caller heard in full, in order (a cleared one is not heard in full). */
  spoken(): string[];
  /** Every utterance sent, with how many of its bytes. */
  heard(): { text: string; bytes: number }[];
}

export function createFakePhone(book: VoiceBook, clock: { now(): number }, streamId = 'stream-fixture-1'): FakePhone {
  let onMessage: ((text: string) => void) | undefined;
  const closers: (() => void)[] = [];
  let open = true;
  const sent: FakePhone['sent'] = [];
  const close = (code: number) => {
    if (!open) return;
    open = false;
    phone.closeCode = code;
    for (const cb of closers) cb();
  };
  const deliver = (frame: object) => {
    const text = JSON.stringify(frame);
    queueMicrotask(() => {
      if (open) onMessage?.(text);
    });
  };
  /** The audio between clears, segment by segment. */
  const segments = (): Buffer[] => {
    const out: Buffer[] = [];
    let current: Buffer[] = [];
    for (const { frame } of sent) {
      if (frame.event === 'clearAudio') {
        out.push(Buffer.concat(current));
        current = [];
      } else if (frame.event === 'playAudio' && frame.media) current.push(Buffer.from(frame.media.payload, 'base64'));
    }
    out.push(Buffer.concat(current));
    return out;
  };
  const phone: FakePhone = {
    streamId,
    sent,
    closeCode: undefined,
    socket: {
      onMessage(cb) {
        onMessage = cb;
      },
      onClose(cb) {
        closers.push(cb);
      },
      send(text) {
        if (!open) throw new Error('the phone hung up');
        sent.push({ at: clock.now(), frame: JSON.parse(text) });
      },
      close: (code) => close(code),
      isOpen: () => open,
    },
    talk(bytes = Buffer.alloc(160, 0xff)) {
      deliver({
        event: 'media',
        streamId,
        media: { track: 'inbound', payload: bytes.toString('base64') },
      });
    },
    dtmf(digit) {
      deliver({ event: 'dtmf', streamId, dtmf: { digit } });
    },
    hangUp: () => close(1000),
    played: () => Buffer.concat(segments()),
    clears: () => sent.filter(({ frame }) => frame.event === 'clearAudio').map(({ at }) => at),
    playedAfter: (at) =>
      Buffer.concat(
        sent
          .filter(({ at: when, frame }) => when > at && frame.event === 'playAudio' && frame.media)
          .map(({ frame }) => Buffer.from(frame.media?.payload ?? '', 'base64')),
      ),
    heard: () => book.decode(phone.played()),
    spoken() {
      // An utterance counts once all its bytes were sent before the next clear.
      const out: string[] = [];
      for (const segment of segments()) {
        for (const run of book.decode(segment)) {
          if (run.text === '?') continue;
          const whole = book.mulawBytes(run.text);
          for (let n = Math.floor(run.bytes / whole); n > 0; n--) out.push(run.text);
        }
      }
      return out;
    },
  };
  return phone;
}

// ---- The fake Live server ---------------------------------------------------------------------

/** When a reply's transcript arrives, against its audio. */
export type TranscriptTiming = 'ahead' | 'with' | 'behind' | 'never';

export interface ReplyScript {
  transcript?: TranscriptTiming;
  /** How far behind (or ahead) of the audio the transcript is. Default 600 ms. */
  lagMs?: number;
  /** Letters per frame. Default 5. */
  chunkChars?: number;
  /** Send `turnComplete` at the end. Default true. */
  turnComplete?: boolean;
  /** Text instead of audio (a session set up for `text_out`). */
  asText?: boolean;
}

export interface FakeLiveSession {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  /** Every client frame, parsed, in order. */
  readonly received: Record<string, unknown>[];
  readonly closed: boolean;
  setup(): Record<string, unknown> | undefined;
  instructions(): string | undefined;
  /** `realtimeInput.audio` frames received. */
  audioFrames(): number;
  /** Every `clientContent` turn received, in order. */
  clientTurns(): { role: string; text: string }[];
  toolResponses(): { id: string; name: string; response: Record<string, unknown> }[];
  /** Raw server frame, delivered one microtask later. */
  send(frame: Record<string, unknown>): void;
  setupComplete(): void;
  hear(text: string): void;
  /** Speaks `text` as audio (and transcript) from now on the fake clock; resolves when the last frame is sent. */
  reply(text: string, script?: ReplyScript): Promise<void>;
  interrupt(): void;
  toolCall(name: string, args: Record<string, unknown>, id?: string): void;
  toolCallCancellation(ids: string[]): void;
  usage(details: { inputAudio?: number; outputAudio?: number; inputText?: number; outputText?: number }): void;
  goAway(): void;
  /** Closes the session from Live's side, with the close code and reason Google would give. */
  close(code?: number, reason?: string): void;
}

export interface FakeLive {
  readonly connect: LiveConnect;
  readonly sessions: FakeLiveSession[];
  latest(): FakeLiveSession;
  /** How long `setupComplete` waits after `setup`; default at once. */
  setupDelayMs: number;
  /** Called on every new session once it is set up. */
  onSession?: (session: FakeLiveSession) => void;
}

export function createFakeLive(book: VoiceBook, timers: RelayTimers): FakeLive {
  const later = laterOf(timers);
  const live: FakeLive = {
    sessions: [],
    setupDelayMs: 0,
    latest() {
      const session = live.sessions.at(-1);
      if (!session) throw new Error('no Live session was opened');
      return session;
    },
    connect: (url, headers) => {
      const { client, session } = fakeSession(url, headers, book, later, () => live.setupDelayMs, live);
      live.sessions.push(session);
      return client;
    },
  };
  return live;
}

function fakeSession(
  url: string,
  headers: Readonly<Record<string, string>>,
  book: VoiceBook,
  later: (ms: number, fn: () => void) => () => void,
  setupDelay: () => number,
  owner: FakeLive,
): { client: LiveSocket; session: FakeLiveSession } {
  let toClient: ((text: string) => void) | undefined;
  const clientClosers: ((code?: number, reason?: string) => void)[] = [];
  let closed = false;
  const received: Record<string, unknown>[] = [];
  const pending = new Set<() => void>();
  let nextCall = 1;

  const close = (code?: number, reason?: string) => {
    if (closed) return;
    closed = true;
    for (const cancel of pending) cancel();
    pending.clear();
    queueMicrotask(() => {
      for (const cb of clientClosers) cb(code, reason);
    });
  };
  const schedule = (ms: number, fn: () => void) => {
    if (ms <= 0) {
      fn();
      return;
    }
    const cancel = later(ms, () => {
      pending.delete(cancel);
      fn();
    });
    pending.add(cancel);
  };

  const session: FakeLiveSession = {
    url,
    headers,
    received,
    get closed() {
      return closed;
    },
    setup: () => received.find((frame) => 'setup' in frame)?.setup as Record<string, unknown> | undefined,
    instructions() {
      const setup = session.setup() as { systemInstruction?: { parts?: { text?: string }[] } } | undefined;
      return setup?.systemInstruction?.parts?.map((part) => part.text ?? '').join('');
    },
    audioFrames: () =>
      received.filter((frame) => (frame.realtimeInput as { audio?: unknown } | undefined)?.audio !== undefined).length,
    clientTurns: () =>
      received.flatMap((frame) => {
        const turns = (frame.clientContent as { turns?: { role: string; parts: { text: string }[] }[] } | undefined)
          ?.turns;
        return (turns ?? []).map((turn) => ({ role: turn.role, text: turn.parts.map((part) => part.text).join('') }));
      }),
    toolResponses: () =>
      received.flatMap(
        (frame) =>
          ((frame.toolResponse as { functionResponses?: unknown[] } | undefined)?.functionResponses ?? []) as {
            id: string;
            name: string;
            response: Record<string, unknown>;
          }[],
      ),
    send(frame) {
      if (closed) return;
      const text = JSON.stringify(frame);
      queueMicrotask(() => {
        if (!closed) toClient?.(text);
      });
    },
    setupComplete: () => session.send({ setupComplete: {} }),
    hear: (text) => session.send({ serverContent: { inputTranscription: { text, finished: true } } }),
    reply(text, script = {}) {
      const timing = script.transcript ?? 'with';
      const lag = script.lagMs ?? 600;
      const size = script.chunkChars ?? 5;
      const chunks: string[] = [];
      for (let at = 0; at < text.length; at += size) chunks.push(text.slice(at, at + size));
      const chunkMs = size * FAKE_MS_PER_CHAR;
      const whole = book.pcm24k(text);
      const audioStart = timing === 'ahead' ? lag : 0;
      let last = 0;
      const at = (ms: number, frame: Record<string, unknown>) => {
        last = Math.max(last, ms);
        schedule(ms, () => session.send(frame));
      };
      chunks.forEach((chunk, i) => {
        const audioAt = audioStart + i * chunkMs;
        if (script.asText) {
          at(audioAt, { serverContent: { modelTurn: { parts: [{ text: chunk }] } } });
          return;
        }
        const audio = whole.subarray(
          i * size * SAMPLES_24K_PER_CHAR * 2,
          (i * size + chunk.length) * SAMPLES_24K_PER_CHAR * 2,
        );
        at(audioAt, {
          serverContent: {
            modelTurn: {
              parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: audio.toString('base64') } }],
            },
          },
        });
        if (timing === 'never') return;
        const transcriptAt = timing === 'ahead' ? i * 10 : timing === 'behind' ? audioAt + lag : audioAt;
        at(transcriptAt, { serverContent: { outputTranscription: { text: chunk } } });
      });
      const end = audioStart + chunks.length * chunkMs;
      if (script.turnComplete !== false) at(end, { serverContent: { generationComplete: true, turnComplete: true } });
      return new Promise<void>((resolve) => schedule(last + 1, resolve));
    },
    interrupt() {
      for (const cancel of pending) cancel();
      pending.clear();
      session.send({ serverContent: { interrupted: true } });
    },
    toolCall(name, args, id = `call-${nextCall++}`) {
      session.send({ toolCall: { functionCalls: [{ id, name, args }] } });
    },
    toolCallCancellation: (ids) => session.send({ toolCallCancellation: { ids } }),
    usage: ({ inputAudio = 0, outputAudio = 0, inputText = 0, outputText = 0 }) =>
      session.send({
        usageMetadata: {
          promptTokenCount: inputAudio + inputText,
          responseTokenCount: outputAudio + outputText,
          promptTokensDetails: [
            { modality: 'AUDIO', tokenCount: inputAudio },
            { modality: 'TEXT', tokenCount: inputText },
          ],
          responseTokensDetails: [
            { modality: 'AUDIO', tokenCount: outputAudio },
            { modality: 'TEXT', tokenCount: outputText },
          ],
        },
      }),
    goAway: () => session.send({ goAway: { timeLeft: '10s' } }),
    close,
  };

  const client: LiveSocket = {
    onMessage(cb) {
      toClient = cb;
    },
    onClose(cb) {
      clientClosers.push(cb);
    },
    send(text) {
      if (closed) throw new Error('the Live session is closed');
      const frame = JSON.parse(text) as Record<string, unknown>;
      queueMicrotask(() => {
        if (closed) return;
        received.push(frame);
        if ('setup' in frame) {
          schedule(setupDelay(), () => {
            session.setupComplete();
            owner.onSession?.(session);
          });
        }
      });
    },
    close() {
      close();
    },
  };
  return { client, session };
}

/**
 * The same fake server on a real WebSocket on 127.0.0.1, for the test of Cardea's own socket. It answers
 * `setup` with `setupComplete` and records what it got, the handshake headers included.
 */
export async function listenFakeLive(): Promise<{
  baseURL: string;
  received: Record<string, unknown>[];
  headers: Record<string, string | string[] | undefined>[];
  paths: string[];
  close(): Promise<void>;
}> {
  const port = await new Promise<number>((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port: free } = probe.address() as AddressInfo;
      probe.close(() => resolve(free));
    });
  });
  const wss = new WebSocketServer({ host: '127.0.0.1', port });
  const received: Record<string, unknown>[] = [];
  const headers: Record<string, string | string[] | undefined>[] = [];
  const paths: string[] = [];
  wss.on('connection', (socket, req) => {
    headers.push({ ...req.headers });
    paths.push(req.url ?? '');
    socket.on('message', (data) => {
      const frame = JSON.parse(data.toString()) as Record<string, unknown>;
      received.push(frame);
      if ('setup' in frame) socket.send(JSON.stringify({ setupComplete: {} }));
    });
  });
  await new Promise<void>((resolve) => wss.once('listening', () => resolve()));
  return {
    baseURL: `http://127.0.0.1:${port}/v1beta`,
    received,
    headers,
    paths,
    close: () =>
      new Promise<void>((resolve) => {
        for (const client of wss.clients) client.terminate();
        wss.close(() => resolve());
      }),
  };
}
