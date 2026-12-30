import { z } from 'zod';
import {
  type MeetingAudioMetric,
  type MeetingHearingSample,
  type MeetingUtterance,
  type StreamingStt,
  UNNAMED_SPEAKER,
} from '../../../contracts/meeting.js';
import type { JoinerClock } from './joiner.js';

const trackId = z.number().int().positive();
const packet = z.union([
  z.object({ id: trackId, ended: z.literal(true) }),
  z.object({
    id: trackId,
    name: z.string().max(120).optional(),
    at: z.number().nonnegative(),
    audio: z.string().length(1368),
  }),
]);

interface Receiver {
  stream: ReturnType<StreamingStt>;
  name?: string;
  lastVoice?: number;
  onset?: number;
  activeAt: number;
  talking: boolean;
}

// Meet emits stable deltas, whereas a recognizer final can span several deltas.
// Keep only the unconsumed words, scoped to this meeting and speaker.
export function words(text: string) {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim();
}

/** Two recognizers write one utterance a little differently ("Ember", "Amber"): most words are shared. */
function alike(a: string, b: string) {
  const [short = [], long = []] = [a, b].map((text) => text.split(' ')).sort((x, y) => x.length - y.length);
  if (short.length < 3) return a === b;
  const left = [...long];
  let shared = 0;
  for (const word of short) {
    const at = left.indexOf(word);
    if (at < 0) continue;
    left.splice(at, 1);
    shared++;
  }
  return shared / short.length >= 0.7;
}

/** A voice this recent is somebody speaking now, whatever the page shows. */
const VOICE_NEAR_MS = 1000;
/** A caption settles after the recognizer is done, by about this much at most. */
const HEARD_NEAR_MS = 3000;
/** How long a caption waits for the recognizer once everybody has stopped talking. */
const UNHEARD_MS = 3500;
/** The recognizer writes when somebody pauses. Even if nobody does, a caption waits no longer than this. */
const UNHEARD_TALKING_MS = 15_000;

export function meetingEars(
  clock: JoinerClock,
  deliver: (line: MeetingUtterance) => void,
  barge: (at: number) => void,
  report: (metric: MeetingAudioMetric) => void,
  disable: () => void,
) {
  const receivers = new Map<number, Receiver>();
  let open: StreamingStt | undefined;
  let closed = false;
  let caption: ((line: MeetingUtterance) => void) | undefined;
  /** Sound without a word from the recognizer, mostly without a break: quiet takes off it as fast as sound adds. */
  let unheardMs = 0;
  let countedUntil = -Infinity;
  let warned = false;
  function heard() {
    unheardMs = 0;
    countedUntil = -Infinity;
    warned = false;
  }
  let lastFrame = 0;
  let lastVoice = -Infinity;
  /** When somebody last talked: sound that held on, not a key or a click. */
  let lastTalk = -Infinity;
  const finals: { name?: string; at: number; remaining: string }[] = [];
  /** When each speaker's last utterance came from the recognizer; '' is somebody it has no name for. */
  const recognized = new Map<string, number>();
  let waiting: { line: MeetingUtterance; since: number }[] = [];

  /** True when the recognizer should have written what a caption since `since` says. */
  function unheard(since: number, now: number) {
    return now - Math.max(since, lastVoice) >= UNHEARD_MS || now - since >= UNHEARD_TALKING_MS;
  }

  function covered(line: MeetingUtterance, now: number) {
    while (finals[0] && now - finals[0].at > 10000) finals.shift();
    const delta = words(line.text);
    if (!delta) return false;
    const match = finals.findIndex(
      ({ name, remaining }) =>
        (!name || name === line.speaker) && (remaining === delta || remaining.startsWith(`${delta} `)),
    );
    const final = finals[match];
    if (!final) {
      // Different recognizers may disagree on wording. Pair one variant only
      // while the same speaker's final is recent and no new speech has begun.
      const variant = finals.findIndex(
        ({ name, at, remaining }) =>
          now - at <= 3500 && (name === line.speaker ? lastVoice <= at : !name && alike(remaining, delta)),
      );
      if (variant < 0) return false;
      // Without a name the caption may bring the same words in two pieces, so it stays until it is old.
      if (finals[variant]?.name) finals.splice(variant, 1);
      return true;
    }
    final.name ??= line.speaker;
    final.remaining = final.remaining.slice(delta.length).trimStart();
    if (!final.remaining) finals.splice(match, 1);
    return true;
  }

  // Allow server VAD its full endpointing delay (up to 3 s) plus time for a final.
  // The caption poll also sweeps muted tracks that stop producing frames.
  function expire(now: number) {
    for (const [id, receiver] of receivers) {
      if (now - receiver.activeAt < 5000) continue;
      receivers.delete(id);
      receiver.stream.close();
    }
  }

  function clear() {
    open = undefined;
    caption = undefined;
    heard();
    finals.length = 0;
    recognized.clear();
    const retired = [...receivers.values()];
    receivers.clear();
    for (const receiver of retired) receiver.stream.close();
  }
  function fallback(fallback: NonNullable<MeetingAudioMetric['fallback']>) {
    if (closed || !open) return;
    clear();
    disable();
    report({ fallback });
    for (const item of waiting.splice(0)) deliver(item.line);
  }
  function frame(raw: unknown) {
    if (!open || closed) return;
    const parsed = packet.safeParse(raw);
    if (!parsed.success) return fallback('capture_failed');
    const data = parsed.data;
    let receiver = receivers.get(data.id);
    if ('ended' in data) {
      receivers.delete(data.id);
      receiver?.stream.close();
      return;
    }
    const bytes = Buffer.from(data.audio, 'base64');
    if (bytes.length !== 1024) return fallback('capture_failed');
    // LiveKit forwards frame.data.buffer. Never expose the surrounding Node buffer pool.
    const samples = new Int16Array(Uint8Array.from(bytes).buffer);
    lastFrame = clock.now();
    const power = samples.reduce((sum, x) => sum + x * x, 0) / samples.length;
    const voiced = power >= 520 ** 2;
    if (!receiver && !voiced) return;
    try {
      if (!receiver) {
        if (receivers.size >= 16) return fallback('capture_failed');
        let stream: Receiver['stream'] | undefined;
        stream = open(
          (text) => {
            const current = receivers.get(data.id);
            if (!stream || !current || current.stream !== stream || closed || !text.trim()) return;

            heard();
            const transcript = text.trim().slice(0, 4000);
            const now = clock.now();
            finals.push({ name: current.name, at: now, remaining: words(transcript) });
            recognized.set(current.name ?? '', now);
            if (finals.length > 32) finals.shift();
            // A caption already waiting for this exact utterance can supply
            // a missing name. Never borrow the name from an unrelated line.
            const labels = new Set(
              waiting.filter(({ line }) => alike(words(line.text), words(transcript))).map(({ line }) => line.speaker),
            );
            const speaker = current.name || (labels.size === 1 ? [...labels][0] : undefined);
            waiting = waiting.filter(({ line }) => !covered(line, now));
            deliver({
              text: transcript,
              speaker: speaker || UNNAMED_SPEAKER,
              speechEnd: current.lastVoice,
            });
          },
          () => {
            if (!stream || receivers.get(data.id)?.stream === stream) fallback('stt_failed');
          },
        );
        if (!open) return stream.close();
        receiver = { stream, talking: false, activeAt: lastFrame };
        receivers.set(data.id, receiver);
      }
      // Require sustained energy before interrupting. Feed the recognizer from
      // the first voiced frame so the onset of short words is preserved.
      if (voiced) {
        // Count the union of voiced 24 kHz packets on the shared page clock.
        // Gaps take time off and simultaneous speakers cover the same interval.
        const frameMs = samples.length / 24;
        unheardMs = Math.max(0, unheardMs - Math.max(0, data.at - frameMs - countedUntil));
        unheardMs += Math.max(0, Math.min(frameMs, data.at - countedUntil));
        countedUntil = Math.max(countedUntil, data.at);
        if (!warned && unheardMs >= 20000) {
          report({ fallback: 'no_utterance' });
          warned = true;
        }
        receiver.activeAt = lastFrame;
        if (!receiver.talking && data.at - (receiver.lastVoice ?? 0) > 50) receiver.onset = undefined;
        lastVoice = lastFrame;
        receiver.name = data.name || (receiver.talking ? receiver.name : undefined);
        receiver.lastVoice = data.at;
        if (!receiver.talking && receiver.onset !== undefined && data.at - receiver.onset >= 120) {
          receiver.talking = true;
          barge(receiver.onset);
        }
        if (receiver.talking) lastTalk = lastFrame;
        receiver.onset ??= data.at - frameMs;
      } else {
        if (data.at - (receiver.lastVoice ?? 0) >= 160) receiver.talking = false;
        if (!receiver.talking) receiver.onset = undefined;
      }
      receiver.stream.push(samples, { voiced, name: receiver.name });
    } catch {
      fallback('stt_failed');
    }
  }
  /** The recogniser writes the words by itself, whatever the captions do; nobody has to be speaking. */
  const working = () => !closed && open !== undefined && caption === undefined;
  return {
    /**
     * What the page shows and the sound together: the captions may be off while the recogniser works, and then a
     * voice in the sound is somebody speaking. With the captions on, the page says who speaks.
     */
    look: ({ captionsOn, othersSpeaking, othersCaptioned }: MeetingHearingSample) => ({
      captionsOn: captionsOn || working(),
      othersSpeaking: othersSpeaking || (!captionsOn && clock.now() - lastTalk < VOICE_NEAR_MS),
      othersCaptioned,
    }),
    pause() {
      clear();
      waiting.length = 0;
      lastVoice = -Infinity;
      lastTalk = -Infinity;
      disable();
    },
    start(stt: StreamingStt, onCaption?: (line: MeetingUtterance) => void) {
      caption = onCaption;
      if (closed) return;
      open = stt;
      lastFrame = clock.now();
    },
    frame,
    failed: () => fallback('capture_failed'),
    captions(lines: MeetingUtterance[]) {
      if (closed) return;
      if (!open) {
        for (const line of lines) deliver(line);
        return;
      }
      const now = clock.now();
      expire(now);
      if (caption) {
        // In addressed mode a valid caption can be heard without a model turn.
        if (lines.some((line) => line.text.trim())) heard();
        for (const line of lines) caption(line);
        return;
      }
      for (const line of lines) {
        if (!covered(line, now)) waiting.push({ line, since: now });
      }
      // Meet sends no sound until somebody else is in the call. Only their caption shows there was any to hear.
      if (!waiting[0]) return;
      if (now - lastFrame >= 2500) return fallback('no_audio');
      // Captions write one language: another one comes out as other words altogether. A speaker who was
      // recognized around then is heard, so that caption is dropped and the recognizer kept.
      waiting = waiting.filter(({ line, since }) => {
        const at = Math.max(recognized.get(line.speaker ?? '') ?? -Infinity, recognized.get('') ?? -Infinity);
        return !unheard(since, now) || at < since - HEARD_NEAR_MS;
      });
      if (waiting[0] && unheard(waiting[0].since, now)) fallback('stt_failed');
    },
    close() {
      closed = true;
      clear();
      waiting.length = 0;
    },
  };
}
