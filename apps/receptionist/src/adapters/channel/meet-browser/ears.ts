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

/** Whether a line written of a voice may give it the name of this caption: a few words are in many sentences. */
function sameLine(caption: string, final: string) {
  const [short = 0, long = 0] = [caption, final].map((text) => text.split(' ').length).sort((x, y) => x - y);
  return alike(caption, final) && (short >= 5 || long <= short * 2);
}

/**
 * Whether most of the words of `caption` are in `recognized`, in their order and close together: a few words of a
 * long caption are not the caption, and the small words of a long talk are in every sentence.
 */
function wrote(recognized: string, caption: string) {
  const wanted = caption.split(' ');
  if (wanted.length < 3) return ` ${recognized} `.includes(` ${caption} `);
  const all = recognized.split(' ');
  const span = Math.ceil(wanted.length * 1.3);
  for (let from = 0; from === 0 || from <= all.length - span; from++) {
    // The longest run of words the two have in common, gaps allowed.
    let row = new Array<number>(wanted.length + 1).fill(0);
    for (const word of all.slice(from, from + span)) {
      const next = [0];
      for (let i = 1; i <= wanted.length; i++)
        next[i] = word === wanted[i - 1] ? (row[i - 1] ?? 0) + 1 : Math.max(row[i] ?? 0, next[i - 1] ?? 0);
      row = next;
    }
    if ((row[wanted.length] ?? 0) / wanted.length >= 0.7) return true;
  }
  return false;
}

/** A voice this recent is somebody speaking now, whatever the page shows. */
const VOICE_NEAR_MS = 1000;
/** A caption settles after the recognizer is done, by about this much at most. */
const HEARD_NEAR_MS = 3000;
/** How long a caption waits for the recognizer once everybody has stopped talking. */
const UNHEARD_MS = 3500;
/** The recognizer writes when somebody pauses. Even if nobody does, a caption waits no longer than this. */
const UNHEARD_TALKING_MS = 15_000;
/** How long before a caption its words may have been recognized. */
const WROTE_NEAR_MS = 10_000;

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
  const finals: { name?: string; at: number; remaining: string; whole: string }[] = [];
  /** What the recognizer wrote lately, whole; `speaker` is whose it is, once the page or a caption told. */
  let written: { track: number; speaker?: string; at: number; text: string; captioned: boolean }[] = [];
  /** Who has captions, and whether the recognizer ever wrote the words of one: then it hears them. */
  const captioned = new Map<string, boolean>();
  let waiting: { line: MeetingUtterance; since: number }[] = [];

  /** True when the recognizer should have written what a caption since `since` says. */
  function unheard(since: number, now: number) {
    return now - Math.max(since, lastVoice) >= UNHEARD_MS || now - since >= UNHEARD_TALKING_MS;
  }

  /** Most of the caption's own words were recognized, also when in several pieces. */
  function recognized(line: MeetingUtterance, since: number) {
    const text = words(line.text);
    const near = written.filter(({ at }) => at >= since - WROTE_NEAR_MS);
    const found = near.filter(
      (final) =>
        wrote(final.text, text) &&
        // A word or two are in everybody's sentences.
        (text.split(' ').length > 2 || final.speaker === undefined || final.speaker === line.speaker),
    );
    const tracks = new Set(near.map(({ track }) => track));
    const pieces = [near, ...[...tracks].map((track) => near.filter((final) => final.track === track))];
    if (!found.length && !pieces.some((some) => some.length > 1 && wrote(some.map((f) => f.text).join(' '), text)))
      return false;
    for (const final of found.length ? found : near.filter((final) => wrote(text, final.text))) {
      final.captioned = true;
      final.speaker ??= line.speaker;
    }
    return true;
  }

  /**
   * Captions write one language: another one comes out as other words altogether. So a caption with other words is
   * still of somebody who was heard, when the recognizer wrote a line around then that no caption has the words of.
   * With more than one person on the captions that line may be anybody's: then only of somebody it heard before.
   */
  function otherWords({ speaker }: MeetingUtterance, since: number) {
    return written.some(
      (final) =>
        !final.captioned &&
        final.at >= since - HEARD_NEAR_MS &&
        (final.speaker === undefined
          ? captioned.size < 2 || captioned.get(speaker ?? '') === true
          : final.speaker === speaker),
    );
  }

  /** What was recognized of `text`, as far as a caption has it. */
  function claim(text: string, speaker: string | undefined) {
    const final = written.findLast(
      (one) => !one.captioned && one.text === text && (one.speaker === undefined || one.speaker === speaker),
    );
    if (!final) return;
    final.captioned = true;
    final.speaker ??= speaker;
  }

  const hears = (speaker: string | undefined) => captioned.set(speaker ?? '', true);

  function covered(line: MeetingUtterance, now: number) {
    while (finals[0] && now - finals[0].at > 10000) finals.shift();
    const delta = words(line.text);
    if (!delta) return false;
    const theirs = ({ name }: { name?: string }) => !name || name === line.speaker;
    const whole = finals.findIndex((final) => theirs(final) && final.remaining === delta);
    const match =
      whole >= 0 ? whole : finals.findIndex((final) => theirs(final) && final.remaining.startsWith(`${delta} `));
    const final = finals[match];
    if (!final) {
      // Different recognizers may disagree on wording. Pair one variant only
      // while the same speaker's final is recent and no new speech has begun.
      const variant = finals.findIndex(
        ({ name, at, remaining }) =>
          now - at <= 3500 &&
          (name === line.speaker ? lastVoice <= at : !name && alike(remaining, delta) && wrote(remaining, delta)),
      );
      const other = finals[variant];
      if (!other) return false;
      hears(line.speaker);
      if (alike(other.remaining, delta)) claim(other.whole, line.speaker);
      // Without a name the caption may bring the same words in two pieces, so it stays until it is old.
      if (other.name) finals.splice(variant, 1);
      return true;
    }
    hears(line.speaker);
    claim(final.whole, line.speaker);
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
    written = [];
    captioned.clear();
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
            const whole = words(transcript);
            finals.push({ name: current.name, at: now, remaining: whole, whole });
            written = written.filter(({ at }) => now - at <= UNHEARD_TALKING_MS + WROTE_NEAR_MS);
            written.push({ track: data.id, speaker: current.name, at: now, text: whole, captioned: false });
            if (finals.length > 32) finals.shift();
            // A caption already waiting for this exact utterance can supply
            // a missing name. Never borrow the name from an unrelated line.
            const labels = new Set(
              waiting.filter(({ line }) => sameLine(words(line.text), whole)).map(({ line }) => line.speaker),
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
      for (const { speaker } of lines) if (!captioned.has(speaker ?? '')) captioned.set(speaker ?? '', false);
      for (const line of lines) {
        if (!covered(line, now)) waiting.push({ line, since: now });
      }
      // Meet sends no sound until somebody else is in the call. Only their caption shows there was any to hear.
      if (!waiting[0]) return;
      if (now - lastFrame >= 2500) return fallback('no_audio');
      // A caption goes only when its own words were recognized, never because somebody else was (s48-all-heard).
      const due = waiting.filter(({ since }) => unheard(since, now));
      waiting = waiting.filter(({ since }) => !unheard(since, now));
      const missed: typeof waiting = [];
      for (const item of due) {
        if (recognized(item.line, item.since)) hears(item.line.speaker);
        else missed.push(item);
      }
      const lost = missed.filter(({ line, since }) => !otherWords(line, since));
      // The recognizer wrote somebody's words around then: it works, only not for these. It stays for the others.
      const works = lost.every(({ since }) => written.some(({ at }) => at >= since - HEARD_NEAR_MS));
      if (!works) {
        waiting = [...lost, ...waiting];
        return fallback('stt_failed');
      }
      for (const { line } of lost) deliver(line);
    },
    close() {
      closed = true;
      clear();
      waiting.length = 0;
    },
  };
}
