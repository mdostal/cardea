// Plivo carries raw 8 kHz mu-law in both directions. Keep the runtime's turn contract
// and translate only at this edge. No caller audio or provider errors go to logs.
import WebSocket from 'ws';
import type { PublicSocket } from '../../../contracts/public-routes.js';
import type { RoomSoundMixer } from '../../../room-sound/mixer.js';
import { muLawDecode, muLawEncode } from '../../../room-sound/pcm.js';
import { socketUrl } from '../../../testing/socket-url.js';
import type { RelaySocket } from '../../voice-runtime/carrier-speech/session.js';

export interface Speech {
  listen(
    receive: (text: string, last: boolean) => void,
    fail: () => void,
  ): { audio(bytes: Buffer): void; close(): void };
  /** One part of a line as 8 kHz mono mu-law. */
  speak(text: string, signal: AbortSignal): Promise<Buffer>;
  /** The parts a line is spoken in, in order; without it a line is spoken whole. */
  parts?(text: string): string[];
  /** Speaks the greeting over the stream itself, instead of leaving it to the carrier's voice (PANT-2785). */
  greets?: boolean;
}
export function deepgram(key: string): Speech {
  const headers = { Authorization: `Token ${key}` };
  return {
    listen(receive, fail) {
      const ws = new WebSocket(
        socketUrl(
          'wss://api.deepgram.com/v1/listen?model=nova-3&encoding=mulaw&sample_rate=8000&channels=1&interim_results=true&endpointing=400',
        ),
        { headers, handshakeTimeout: 8000, maxPayload: 262144 },
      );
      let pending: Buffer[] = [];
      let size = 0;
      let stopped = false;
      let phrase = '';
      ws.on('open', () => {
        for (const bytes of pending) ws.send(bytes);
        pending = [];
      });
      ws.on('message', (data) => {
        try {
          const result = JSON.parse(data.toString());
          if (result.type !== 'Results') return;
          const text = result.channel.alternatives[0].transcript;
          if (typeof text !== 'string') return fail();
          if (result.is_final) phrase = `${phrase} ${text}`.trim();
          if (phrase.length > 3000) return fail();
          if (result.speech_final && phrase) {
            receive(phrase, true);
            phrase = '';
          } else if (text) receive(text, false);
        } catch {
          fail();
        }
      });
      ws.on('error', () => {
        if (!stopped) fail();
      });
      ws.on('close', () => {
        if (!stopped) fail();
      });
      return {
        audio(bytes) {
          if (ws.readyState === WebSocket.CONNECTING) {
            size += bytes.length;
            if (size > 64000) return fail();
            pending.push(bytes);
          } else if (ws.readyState === WebSocket.OPEN && ws.bufferedAmount < 64000) ws.send(bytes);
          else fail();
        },
        close() {
          stopped = true;
          ws.close();
        },
      };
    },
    async speak(text, signal) {
      const response = await fetch(
        'https://api.deepgram.com/v1/speak?model=aura-2-thalia-en&encoding=mulaw&sample_rate=8000&container=none',
        {
          method: 'POST',
          headers: { ...headers, 'content-type': 'application/json' },
          body: JSON.stringify({ text }),
          redirect: 'error',
          signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
        },
      );
      if (!response.ok) throw new Error('Speech synthesis failed');
      return Buffer.from(await response.arrayBuffer());
    },
  };
}

/** Room sound between utterances goes out in pieces this long, and at most `BED_LEAD_MS` ahead of the clock. */
const BED_CHUNK_MS = 100;
const BED_LEAD_MS = 200;

/**
 * `bed` is the call's room sound (D79), or undefined for none: it is mixed under each spoken line,
 * sent alone between lines a little ahead of the clock (so a reply never waits behind it), and
 * faded out when the stream closes, which is also when a call is handed to a person.
 */
export function mediaBridge(
  socket: PublicSocket,
  streamId: string,
  callId: string,
  speech: Speech,
  interruptible = true,
  /** Speech recognition or synthesis failed and the stream is closing: the channel speaks for it (PANT-2780). */
  onSpeechFailure: () => void = () => {},
) {
  let bed: RoomSoundMixer | undefined;
  let bedTimer: ReturnType<typeof setInterval> | undefined;
  const controller = new AbortController();
  const sendAudio = (bytes: Buffer) =>
    socket.send(
      JSON.stringify({
        event: 'playAudio',
        media: { contentType: 'audio/x-mulaw', sampleRate: 8000, payload: bytes.toString('base64') },
      }),
    );
  /** True while a spoken line (with the bed under it) is playing at the carrier. */
  let speaking = false;
  /** The clock time up to which bed-only audio has been sent. */
  let bedUntil = 0;
  const pump = () => {
    if (bed === undefined || bed.stopped || speaking || !socket.isOpen()) return;
    const now = Date.now();
    if (bedUntil < now) bedUntil = now;
    while (bedUntil < now + BED_LEAD_MS) {
      sendAudio(muLawEncode(bed.bed(BED_CHUNK_MS * 8)));
      bedUntil += BED_CHUNK_MS;
    }
  };
  let ended = false;
  /** Starts the bed; the room sound may be handed over after the bridge is made, never after it ended. */
  const startBed = (mixer: RoomSoundMixer | undefined) => {
    if (mixer === undefined || ended || bedTimer !== undefined) return;
    bed = mixer;
    bedTimer = setInterval(pump, BED_CHUNK_MS / 2);
    bedTimer.unref();
  };
  /** Fades the bed out; with `fade`, the last piece is sent so the sound does not cut off. */
  const stopBed = (fade: boolean) => {
    ended = true;
    if (bedTimer !== undefined) clearInterval(bedTimer);
    if (bed === undefined || bed.stopped) return;
    bed.stop();
    if (fade && socket.isOpen()) sendAudio(muLawEncode(bed.bed(BED_CHUNK_MS * 8)));
  };
  // Audio may arrive before host.begin has finished loading receptionist state.
  const pending: string[] = [];
  let deliver: (frame: string) => void = (frame) => {
    if (pending.length >= 64) return fail();
    pending.push(frame);
  };
  let closing = false;
  let playback = Promise.resolve();
  let completed: (() => void) | undefined;
  let sequence = 0;
  let queued = 0;
  let generation = 0;
  /** Ends the synthesis of the parts a barge-in dropped. */
  let cut = new AbortController();
  /** One part is synthesised at a time, ahead of playback, so the next is ready when one ends. */
  let synthesis: Promise<unknown> = Promise.resolve();
  const fail = () => {
    if (!socket.isOpen()) return;
    onSpeechFailure();
    socket.close(1011);
  };
  const play = (part: string) => {
    if (++queued > 32) return fail();
    const turn = generation;
    const signal = AbortSignal.any([controller.signal, cut.signal]);
    const live = () => turn === generation && socket.isOpen();
    const audio = synthesis.then(() => (live() ? speech.speak(part, signal) : undefined));
    synthesis = audio.catch(() => {});
    playback = playback
      .then(async () => {
        if (!live()) return;
        // A part a barge-in dropped, or a call that ended, is not a speech failure.
        const spoken = await audio.catch((error: unknown) => {
          if (live()) throw error;
          return undefined;
        });
        if (!spoken || !live()) return;
        speaking = true;
        const bytes = bed === undefined || bed.stopped ? spoken : muLawEncode(bed.mix(muLawDecode(spoken)));
        for (let i = 0; i < bytes.length; i += 8000) sendAudio(bytes.subarray(i, i + 8000));
        // Delay the stream close (and subsequent Redirect) until the closing line has played.
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => completed?.(), Math.ceil(bytes.length / 8) + 2000);
          completed = () => {
            clearTimeout(timer);
            completed = undefined;
            resolve();
          };
          socket.send(JSON.stringify({ event: 'checkpoint', streamId, name: String(++sequence) }));
        });
        if (turn === generation) queued--;
      })
      .catch(fail)
      .finally(() => {
        speaking = false;
        bedUntil = 0;
      });
  };
  const listener = speech.listen((voicePrompt, last) => {
    if (closing) return;
    if (interruptible && queued > 0) {
      generation++;
      queued = 0;
      cut.abort();
      cut = new AbortController();
      socket.send(JSON.stringify({ event: 'clearAudio', streamId }));
      completed?.();
      deliver(JSON.stringify({ type: 'interrupt', utteranceUntilInterrupt: '' }));
    }
    deliver(JSON.stringify({ type: 'prompt', voicePrompt, last }));
  }, fail);
  socket.onClose(() => {
    stopBed(false);
    controller.abort();
    listener.close();
    completed?.();
  });
  const relay: RelaySocket = {
    isOpen: () => !closing && socket.isOpen(),
    onClose: (cb) => socket.onClose(cb),
    onMessage(cb) {
      deliver = cb;
      cb(JSON.stringify({ type: 'setup', sessionId: streamId, callSid: callId }));
      for (const frame of pending.splice(0)) cb(frame);
    },
    send(frame) {
      const message = JSON.parse(frame);
      if (message.type !== 'text' || !message.token.trim()) return;
      for (const part of speech.parts?.(message.token) ?? [message.token]) play(part);
    },
    close(code) {
      closing = true;
      void playback.then(() => {
        stopBed(true);
        if (socket.isOpen()) socket.close(code);
      });
    },
  };
  return {
    relay,
    roomSound: startBed,
    frame(text: string) {
      try {
        const frame = JSON.parse(text);
        if (frame.streamId !== streamId) return socket.close(1008);
        if (frame.event === 'playedStream' && frame.name === String(sequence)) completed?.();
        if (closing) return;
        if (frame.event === 'stop') return socket.close(1000);
        if (frame.event === 'dtmf') deliver(JSON.stringify({ type: 'dtmf', digit: frame.dtmf.digit }));
        if (frame.event === 'media' && frame.media.track === 'inbound') {
          const audio = Buffer.from(frame.media.payload, 'base64');
          if (!audio.length || audio.length > 8000) return socket.close(1008);
          listener.audio(audio);
        }
      } catch {
        socket.close(1008);
      }
    },
  };
}
