// Plivo carries raw 8 kHz mu-law in both directions. Keep the runtime's turn contract
// and translate only at this edge. No caller audio or provider errors go to logs.
import { Secret } from '@cardea/conversation';
import type { PublicSocket } from '../../../contracts/public-routes.js';
import { bedOnLine, type RoomSoundMixer, spokenOnLine } from '../../../room-sound/mixer.js';
import { muLawDecode } from '../../../room-sound/pcm.js';
import { createDeepgramListener } from '../../stt/deepgram-listener.js';
import { isVoice } from '../../stt/google.js';
import type { RelaySocket } from '../../voice-runtime/carrier-speech/session.js';
import { adapterListening } from './listening.js';
import type { SoundTap } from './sound-tap.js';

export interface Speech {
  listen(
    /** `quiet`: with `last` false, the words so far once the voice went quiet. */
    receive: (text: string, last: boolean, quiet?: boolean) => void,
    fail: () => void,
  ): { audio(bytes: Buffer): void; close(): void };
  /** One part of a line as 8 kHz mono mu-law. */
  speak(text: string, signal: AbortSignal): Promise<Buffer>;
  /** The same in pieces, as they are made, so the first is heard before the last exists (PANT-3705). */
  stream?(text: string, signal: AbortSignal): AsyncIterable<Buffer>;
  /** The parts a line is spoken in, in order; without it a line is spoken whole. */
  parts?(text: string): string[];
  /** Speaks the greeting over the stream itself, instead of leaving it to the carrier's voice (PANT-2785). */
  greets?: boolean;
  /** It neither hears nor speaks by itself: the receptionist's own adapters have to. */
  deaf?: boolean;
}
export function deepgram(key: string): Speech {
  const headers = { Authorization: `Token ${key}` };
  // Existing installations keep the key on the line. Use the same listener as an explicit stt.deepgram.
  return adapterListening(createDeepgramListener({ apiKey: Secret.of(key) }), {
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
  });
}

/** Speech is held until this much of a part is there, so that a slow second piece leaves no gap. */
const HELD_BYTES = 1600;

/** A part of a line in pieces: as they are made, or whole from a voice that does not stream. */
async function* spokenBy(speech: Speech, part: string, signal: AbortSignal): AsyncGenerator<Buffer> {
  if (speech.stream) yield* speech.stream(part, signal);
  else yield await speech.speak(part, signal);
}

/** Runs `source` at once and hands its pieces out in order; `done` settles when it has made its last. */
interface Eager {
  pieces: AsyncIterable<Buffer>;
  done: Promise<void>;
  /** It failed before it made a sound. */
  failed(): boolean;
}

function eager(source: AsyncIterable<Buffer>): Eager {
  const made: Buffer[] = [];
  let over = false;
  let error: unknown;
  let wake: () => void = () => {};
  const done = (async () => {
    try {
      for await (const piece of source) {
        made.push(piece);
        wake();
      }
    } catch (cause) {
      error = cause;
    }
    over = true;
    wake();
  })();
  async function* pieces() {
    for (let i = 0; ; i++) {
      while (i >= made.length && !over) {
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }
      const piece = made[i];
      if (piece === undefined) break;
      yield piece;
    }
    if (error !== undefined) throw error;
  }
  return { pieces: pieces(), done, failed: () => error !== undefined && made.length === 0 };
}

/** Milliseconds from the caller's finished words to the first words of the answer, and to its first sound. */
export interface ReplyTiming {
  answerMs: number;
  soundMs: number;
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
  /** Whether what somebody says over a line cuts it short; a function is asked with the words. */
  interruptible: boolean | ((words: string) => boolean) = true,
  /** Speech recognition or synthesis failed and the stream is closing: the channel speaks for it (PANT-2780). */
  onSpeechFailure: () => void = () => {},
  /** How long one reply took, from the end of what the caller said (PANT-3707). No words. */
  onReply: (took: ReplyTiming) => void = () => {},
  /** Asked when a conversation on the stream ends: true keeps the stream open for what follows it (PANT-4151). */
  keeps: () => boolean = () => false,
  /** Hears both sides of the line, for a recording made here (PANT-4256). */
  tap?: Pick<SoundTap, 'line' | 'spoken' | 'cleared'>,
) {
  let bed: RoomSoundMixer | undefined;
  let bedTimer: ReturnType<typeof setInterval> | undefined;
  const controller = new AbortController();
  const sendAudio = (bytes: Buffer) => {
    tap?.spoken(muLawDecode(bytes));
    socket.send(
      JSON.stringify({
        event: 'playAudio',
        media: { contentType: 'audio/x-mulaw', sampleRate: 8000, payload: bytes.toString('base64') },
      }),
    );
  };
  /** True while a spoken line (with the bed under it) is playing at the carrier. */
  let speaking = false;
  /** The clock time up to which bed-only audio has been sent. */
  let bedUntil = 0;
  const pump = () => {
    if (bed === undefined || bed.stopped || speaking || !socket.isOpen()) return;
    const now = Date.now();
    if (bedUntil < now) bedUntil = now;
    while (bedUntil < now + BED_LEAD_MS) {
      sendAudio(bedOnLine(bed, BED_CHUNK_MS * 8));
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
    if (fade && socket.isOpen()) sendAudio(bedOnLine(bed, BED_CHUNK_MS * 8));
  };
  // Audio may arrive before host.begin has finished loading receptionist state.
  const pending: string[] = [];
  let deliver: (frame: string) => void = (frame) => {
    if (pending.length >= 64) return fail();
    pending.push(frame);
  };
  let closing = false;
  let playback = Promise.resolve();
  /** Ends the wait for the line being played; `played` when the carrier says that it was. */
  let completed: ((played?: boolean) => void) | undefined;
  let sequence = 0;
  /** Parts of replies that wait or play, and parts of lines said whole. */
  let queued = 0;
  let wholes = 0;
  /** What is playing, or about to. */
  let playing: 'reply' | 'whole' | undefined;
  /** Lines said whole now, which nobody can talk over: the opening, or one the meeting gave it. */
  let held = 0;
  /**
   * Set while that line is handed over: its parts, and how many of them the carrier played to their end. A reply to
   * somebody who speaks meanwhile waits behind the line and is no part of it.
   */
  let whole: { parts: number; played: number; stands?: () => boolean } | undefined;
  let generation = 0;
  /** Ends the synthesis of the parts a barge-in dropped. */
  let cut = new AbortController();
  /** One part is synthesised at a time, ahead of playback, so the next is ready when one ends. */
  let synthesis: Promise<unknown> = Promise.resolve();
  /** When the words now being answered were whole, and when their answer began; timed once per answer. */
  let heardAt: number | undefined;
  let answeredAt: number | undefined;
  /** Our listening or speaking failed: the stream ends for that, not because the caller left. */
  let broke = false;
  const fail = () => {
    if (!socket.isOpen()) return;
    broke = true;
    onSpeechFailure();
    socket.close(1011);
  };
  const play = (part: string, ready?: Eager) => {
    const turn = generation;
    const line = whole;
    if (line) {
      line.parts++;
      wholes++;
    } else queued++;
    if (queued + wholes > 32) return fail();
    // A cut ends the replies and never a line said whole.
    const signal = line ? controller.signal : AbortSignal.any([controller.signal, cut.signal]);
    const live = () => socket.isOpen() && (line !== undefined || turn === generation);
    const audio = synthesis.then(() => ready ?? (live() ? eager(spokenBy(speech, part, signal)) : undefined));
    synthesis = audio.then((one) => one?.done);
    playback = playback
      .then(async () => {
        if (!live() || line?.stands?.() === false) return;
        playing = line ? 'whole' : 'reply';
        let sent = 0;
        let held: Buffer[] = [];
        const send = () => {
          const spoken = Buffer.concat(held);
          held = [];
          if (spoken.length === 0) return;
          if (heardAt !== undefined && answeredAt !== undefined) {
            onReply({ answerMs: answeredAt - heardAt, soundMs: Date.now() - heardAt });
            heardAt = undefined;
          }
          speaking = true;
          if (sent === 0 && !line) heard.push({ text: part, from: Date.now(), ms: 0 });
          sent += spoken.length;
          // Eight bytes are a millisecond of the line.
          const saying = line ? undefined : heard.at(-1);
          if (saying) saying.ms = sent / 8;
          const bytes = spokenOnLine(bed, spoken);
          for (let i = 0; i < bytes.length; i += 8000) sendAudio(bytes.subarray(i, i + 8000));
        };
        try {
          for await (const piece of (await audio)?.pieces ?? []) {
            if (!live()) return;
            held.push(piece);
            if (held.reduce((sum, one) => sum + one.length, 0) >= HELD_BYTES) send();
          }
        } catch (error) {
          // A part a barge-in dropped, or a call that ended, is not a speech failure.
          if (live()) throw error;
        }
        if (!live()) return;
        send();
        if (sent === 0) return;
        // Delay the stream close (and subsequent Redirect) until the closing line has played.
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => completed?.(), Math.ceil(sent / 8) + 2000);
          completed = (played) => {
            if (played && line) line.played++;
            clearTimeout(timer);
            completed = undefined;
            resolve();
          };
          socket.send(JSON.stringify({ event: 'checkpoint', streamId, name: String(++sequence) }));
        });
      })
      .catch(fail)
      .finally(() => {
        if (line) wholes--;
        else if (turn === generation) queued--;
        playing = undefined;
        speaking = false;
        bedUntil = 0;
      });
  };
  /**
   * The sound of the words the model wrote first, made while it wrote the rest (PANT-4120). It is played only when the
   * line to say begins with exactly these words; until then nobody hears it, and it is thrown away when it does not.
   */
  let ahead: { words: string; sound: Eager; stop: AbortController } | undefined;
  const forget = () => {
    ahead?.stop.abort();
    ahead = undefined;
  };
  const prepare = (words: string) => {
    forget();
    if (closing || !socket.isOpen() || speech.parts === undefined || speech.parts(words).length !== 1) return;
    const stop = new AbortController();
    const signal = AbortSignal.any([controller.signal, stop.signal]);
    ahead = { words, sound: eager(spokenBy(speech, words, signal)), stop };
  };
  /** Takes the sound made ahead for the start of `text`, if that is what it begins with; what is left to say. */
  const playAhead = (text: string): string => {
    const made = ahead;
    if (made === undefined || !text.startsWith(made.words) || /^\S/.test(text.slice(made.words.length))) return text;
    ahead = undefined;
    if (made.sound.failed()) return text;
    // Whoever talks over the line stops this as well.
    cut.signal.addEventListener('abort', () => made.stop.abort(), { once: true });
    play(made.words, made.sound);
    return text.slice(made.words.length).trim();
  };
  /** The words of the reply being spoken that have been heard, by how far its sound has played. */
  let heard: { text: string; from: number; ms: number }[] = [];
  const heardSoFar = () =>
    heard
      .map(({ text, from, ms }) => {
        const words = text.split(/\s+/);
        const share = ms <= 0 ? 0 : (Date.now() - from) / ms;
        return words.slice(0, Math.max(0, Math.floor(words.length * share))).join(' ');
      })
      .filter(Boolean)
      .join(' ');
  /** Drops the reply being said and those that wait; a line said whole, playing or waiting, stays. */
  const cutOff = () => {
    if (queued === 0) return;
    generation++;
    queued = 0;
    cut.abort();
    cut = new AbortController();
    if (playing !== 'whole') {
      socket.send(JSON.stringify({ event: 'clearAudio', streamId }));
      tap?.cleared();
      completed?.();
    }
    deliver(JSON.stringify({ type: 'interrupt', utteranceUntilInterrupt: heardSoFar() }));
    heard = [];
  };
  const listener = speech.listen((voicePrompt, last, quiet) => {
    if (closing || !voicePrompt.trim()) return;
    const cuts = typeof interruptible === 'function' ? interruptible(voicePrompt) : interruptible;
    if (cuts && held === 0) cutOff();
    if (last) {
      forget();
      heardAt = Date.now();
      answeredAt = undefined;
    }
    deliver(JSON.stringify({ type: 'prompt', voicePrompt, last, ...(quiet && !last ? { quiet } : {}) }));
  }, fail);
  socket.onClose(() => {
    stopBed(false);
    controller.abort();
    listener.close();
    completed?.();
  });
  /** Tells the session at most once a second that something can be heard, whether or not words come of it. */
  let soundAt = 0;
  const soundOn = (audio: Buffer) => {
    const now = Date.now();
    if (now - soundAt < 1000 || !isVoice(muLawDecode(audio))) return;
    soundAt = now;
    deliver(JSON.stringify({ type: 'sound' }));
  };
  let kept = false;
  const say = (text: string) => {
    if (queued === 0) heard = [];
    const rest = playAhead(text.trim());
    if (rest !== '') for (const part of speech.parts?.(rest) ?? [rest]) play(part);
  };
  const close = (code: number) => {
    closing = true;
    void playback.then(() => {
      stopBed(true);
      if (socket.isOpen()) socket.close(code);
    });
  };
  /** The stream as one conversation has it; the stream may outlive it and carry another. */
  const relayOf = (): RelaySocket => {
    let over = false;
    return {
      isOpen: () => !over && !closing && socket.isOpen(),
      onClose: (cb) => socket.onClose(() => cb(broke)),
      onMessage(cb) {
        deliver = cb;
        cb(JSON.stringify({ type: 'setup', sessionId: streamId, callSid: callId }));
        for (const frame of pending.splice(0)) cb(frame);
      },
      send(frame) {
        if (over) return;
        const message = JSON.parse(frame);
        if (message.type !== 'text' || !message.token.trim()) return;
        answeredAt ??= Date.now();
        say(message.token);
      },
      prepare(words) {
        if (!over) prepare(words);
      },
      close(code) {
        if (over) return;
        over = true;
        if (code === 1000 && socket.isOpen() && keeps()) {
          kept = true;
          deliver = () => {};
        } else close(code);
      },
    };
  };
  let holding = false;
  return {
    relay: relayOf(),
    /** The conversation ended and the stream was kept open for what follows. */
    kept: () => kept && !closing && socket.isOpen(),
    /** The stream for the next conversation on it. */
    again: relayOf,
    say,
    /** Presses keys on the call: the stream's `sendDTMF`, which takes no pauses (Plivo docs, 29 December 2026). */
    press(keys: string) {
      if (socket.isOpen()) socket.send(JSON.stringify({ event: 'sendDTMF', dtmf: keys }));
    },
    /** Hears what is said while no conversation is on the stream. */
    listen(said: (text: string) => void) {
      deliver = (frame) => {
        const message = JSON.parse(frame);
        if (message.type === 'prompt' && message.last) said(message.voicePrompt);
      };
    },
    /** Whether there is sound under and between the lines. */
    sounding: () => bedTimer !== undefined,
    /** Sound for somebody who waits; the room sound already playing is kept, so it never breaks off. */
    hold(mixer: RoomSoundMixer | undefined) {
      if (bedTimer !== undefined || mixer === undefined) return;
      holding = true;
      startBed(mixer);
    },
    unhold() {
      if (!holding) return;
      holding = false;
      clearInterval(bedTimer);
      bedTimer = undefined;
      bed = undefined;
    },
    close: () => close(1000),
    /** Closes at once, with nothing left to play: the caller goes on to somebody who is waiting. */
    leave() {
      closing = true;
      stopBed(false);
      if (!socket.isOpen()) return;
      socket.send(JSON.stringify({ event: 'clearAudio', streamId }));
      socket.close(1000);
    },
    roomSound: startBed,
    /** Stops the replies, also while a line said whole plays or waits; that one is still heard (PANT-4301). */
    cut: cutOff,
    /**
     * Runs `say` and waits until what it said has been heard whole. False when the call ended first, when a part made
     * no sound, or when the carrier did not say that it was played. `stands` is asked right before each part: told no,
     * the rest is not said.
     */
    async sayWhole(say: () => void, stands?: () => boolean): Promise<boolean> {
      held++;
      const line = { parts: 0, played: 0, ...(stands === undefined ? {} : { stands }) };
      try {
        whole = line;
        try {
          say();
        } finally {
          whole = undefined;
        }
        await playback;
        return line.parts > 0 && line.played === line.parts && !closing && socket.isOpen();
      } finally {
        held--;
      }
    },
    frame(text: string) {
      try {
        const frame = JSON.parse(text);
        if (frame.streamId !== streamId) return socket.close(1008);
        if (frame.event === 'playedStream' && frame.name === String(sequence)) completed?.(true);
        if (closing) return;
        if (frame.event === 'stop') return socket.close(1000);
        if (frame.event === 'dtmf') deliver(JSON.stringify({ type: 'dtmf', digit: frame.dtmf.digit }));
        if (frame.event === 'media' && frame.media.track === 'inbound') {
          const audio = Buffer.from(frame.media.payload, 'base64');
          if (!audio.length || audio.length > 8000) return socket.close(1008);
          listener.audio(audio);
          tap?.line(muLawDecode(audio));
          soundOn(audio);
        }
      } catch {
        socket.close(1008);
      }
    },
  };
}
