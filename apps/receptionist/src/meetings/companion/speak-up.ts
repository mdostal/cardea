// Speaking up (s18-speak-up, proposed D127): when a line the outside step wrote is said aloud or posted to the
// meeting chat. Nothing reaches the room unless the role's `meetings.companion.room_voice` is ask or auto and the
// meeting's own choice is voice or chat; this module is only built then.
//
// - In ask mode a candidate goes to the operator's private destinations first; a yes within 60 seconds lets it be
//   said, and without one it is dropped. In auto mode it goes on by itself.
// - A line is said only in a pause: nothing heard for the set time, the last line not cut off mid-sentence, and
//   nobody shown speaking, the operator included.
// - Within limits: so many lines a call, a gap between two, never a line already said or posted.
//
// It is a code-started turn for this seat only: the runner says or posts what `deliver` is given, and nothing
// else of the receptionist speaks. Every step is recorded for the operator; the line's text goes to them only.
import { plain } from '../behaviour/text.js';
import { isFragment } from '../behaviour/turns.js';
import type { NoticeTimers } from './notice.js';
import type { OutsideStep, RoomCandidate } from './outside.js';

/** How long the operator has to say yes to a line in ask mode (plan section 7). */
export const ROOM_LINE_ASK_MS = 60_000;
/** How long a line that may be said waits for a pause before it is too old to say. */
export const ROOM_LINE_STALE_MS = 120_000;

export type RoomLineMode = 'ask' | 'auto';
export type RoomLineVia = 'voice' | 'chat';

export interface RoomLineLimits {
  /** `meetings.companion.room_lines_per_call`. */
  linesPerCall: number;
  /** `meetings.companion.room_line_gap_minutes`, in ms. */
  gapMs: number;
  /** `meetings.companion.room_pause_seconds`, in ms. */
  pauseMs: number;
}

export type RoomLineDrop = 'limit' | 'gap' | 'repeat' | 'expired' | 'declined' | 'stale' | 'quiet' | 'not_delivered';

/** One step of one room line, for the operator's stream and the audit. `text` is the outside step's words. */
export type RoomLineEvent =
  | { state: 'pending'; lineId: string; text: string; by: RoomCandidate['by']; until: number }
  | { state: 'approved'; lineId: string }
  | { state: 'said' | 'posted'; lineId: string; text: string; by: RoomCandidate['by'] }
  | { state: 'dropped'; lineId: string; reason: RoomLineDrop; by: RoomCandidate['by'] };

/** A line heard in the meeting, the operator's own included: the room speaks over nobody. */
export interface HeardLine {
  text: string;
}

export interface SpeakUpDeps {
  mode: RoomLineMode;
  via: RoomLineVia;
  limits: RoomLineLimits;
  timers: NoticeTimers;
  /** The receptionist's name in the room: a line that calls it is a finished one. */
  name: string;
  outside: Pick<OutsideStep, 'run'>;
  /** Says or posts the line; false when it could not. */
  deliver(text: string, via: RoomLineVia): Promise<boolean>;
  record(event: RoomLineEvent): void;
  newId(): string;
}

export interface SpeakUp {
  /** A line heard (spoken, never the chat): the pause starts again from it. */
  heard(line: HeardLine): void;
  /** Whether somebody is shown speaking now, at each look. */
  speaking(othersSpeaking: boolean): void;
  /** The operator's yes to a pending line, from the private destinations. False when there is none by that id. */
  approve(lineId: string): boolean;
  decline(): boolean;
  /** A line said or posted in the room by other means (the operator's "say: …"): it is never repeated. */
  said(text: string): void;
  /** "Stay quiet": nothing more is said, and what waits is dropped. */
  stop(): void;
  /** How many room lines it said or posted this call. */
  lines(): number;
}

interface Line {
  id: string;
  text: string;
  by: RoomCandidate['by'];
  /** `pending` waits for the operator's yes; `ready` waits for a pause. */
  state: 'pending' | 'ready';
  until: number;
  timer?: unknown;
}

export function createSpeakUp(deps: SpeakUpDeps): SpeakUp {
  const { timers, limits } = deps;
  let stopped = false;
  let lastHeard = timers.now();
  let cutOff = false;
  let othersSpeaking = false;
  let count = 0;
  let lastLine: number | undefined;
  let running = false;
  /** A pause came while the outside step was still at work on an earlier one: it is taken up when that ends. */
  let missed = false;
  let delivering = false;
  let line: Line | undefined;
  let pauseTimer: unknown;
  const spoken = new Set<string>();

  const drop = (reason: RoomLineDrop, dropped: { id: string; by: RoomCandidate['by'] }) =>
    deps.record({ state: 'dropped', lineId: dropped.id, reason, by: dropped.by });

  const clear = (held: Line) => {
    if (held.timer !== undefined) timers.clearTimeout(held.timer);
    if (line === held) line = undefined;
  };

  /** Why a line may not go now, when it may not. */
  const barred = (text: string): RoomLineDrop | undefined => {
    if (count >= limits.linesPerCall) return 'limit';
    if (spoken.has(plain(text))) return 'repeat';
    if (lastLine !== undefined && timers.now() - lastLine < limits.gapMs) return 'gap';
    return undefined;
  };

  const paused = (): boolean =>
    !stopped && !othersSpeaking && !cutOff && timers.now() - lastHeard >= limits.pauseMs && !delivering;

  const schedule = (ms: number) => {
    if (pauseTimer !== undefined) timers.clearTimeout(pauseTimer);
    pauseTimer = timers.setTimeout(
      () => {
        pauseTimer = undefined;
        void atPause();
      },
      Math.max(0, ms),
    );
  };

  const deliver = async (ready: Line) => {
    clear(ready);
    const why = barred(ready.text);
    if (why !== undefined) return drop(why, ready);
    delivering = true;
    const ok = await deps.deliver(ready.text, deps.via).catch(() => false);
    delivering = false;
    if (!ok) return drop('not_delivered', ready);
    count += 1;
    lastLine = timers.now();
    spoken.add(plain(ready.text));
    deps.record({ state: deps.via === 'voice' ? 'said' : 'posted', lineId: ready.id, text: ready.text, by: ready.by });
  };

  const ready = (held: Line) => {
    if (held.timer !== undefined) timers.clearTimeout(held.timer);
    held.state = 'ready';
    held.until = timers.now() + ROOM_LINE_STALE_MS;
    held.timer = timers.setTimeout(() => {
      if (line !== held) return;
      clear(held);
      drop('stale', held);
    }, ROOM_LINE_STALE_MS);
  };

  /** Takes the first candidate it may hold, and drops the rest; returns the line it holds. */
  const take = (candidates: readonly RoomCandidate[]): Line | undefined => {
    for (const candidate of candidates) {
      const id = deps.newId();
      const why = line !== undefined ? 'limit' : barred(candidate.text);
      if (why !== undefined || stopped) {
        drop(stopped ? 'quiet' : (why ?? 'limit'), { id, by: candidate.by });
        continue;
      }
      const held: Line = { id, text: candidate.text, by: candidate.by, state: 'pending', until: 0 };
      line = held;
      if (deps.mode === 'auto') {
        ready(held);
        continue;
      }
      held.until = timers.now() + ROOM_LINE_ASK_MS;
      held.timer = timers.setTimeout(() => {
        if (line !== held || held.state !== 'pending') return;
        clear(held);
        drop('expired', held);
      }, ROOM_LINE_ASK_MS);
      deps.record({ state: 'pending', lineId: id, text: held.text, by: held.by, until: held.until });
    }
    return line;
  };

  const atPause = async () => {
    // A timer may fire a moment early: the pause is asked about again when it is really over, not at the next line.
    const left = limits.pauseMs - (timers.now() - lastHeard);
    if (left > 0 && !stopped && !othersSpeaking && !cutOff) return schedule(left);
    if (!paused()) return;
    if (line?.state === 'ready') return deliver(line);
    // Something waits for the operator, the limit is reached or the gap is not over: the outside step is not asked.
    if (line !== undefined || count >= limits.linesPerCall) return;
    if (running) {
      missed = true;
      return;
    }
    if (lastLine !== undefined && timers.now() - lastLine < limits.gapMs) return;
    running = true;
    const run = await deps.outside.run().catch(() => ({ status: 'nothing' as const }));
    running = false;
    if (missed) {
      missed = false;
      if (!stopped) schedule(limits.pauseMs - (timers.now() - lastHeard));
    }
    if (stopped || run.status !== 'candidates') return;
    const taken = take(run.candidates);
    // The model took a moment: the line goes only if the pause still holds, otherwise at the next one.
    if (taken?.state === 'ready' && paused()) await deliver(taken);
  };

  return {
    heard(heard) {
      if (stopped) return;
      lastHeard = timers.now();
      cutOff = isFragment(heard.text, { receptionistName: deps.name, asked: undefined });
      schedule(limits.pauseMs);
    },
    speaking(now) {
      if (stopped || now === othersSpeaking) return;
      othersSpeaking = now;
      if (now) lastHeard = timers.now();
      else schedule(limits.pauseMs - (timers.now() - lastHeard));
    },
    decline() {
      if (line?.state !== 'pending' || stopped) return false;
      const held = line;
      clear(held);
      drop('declined', held);
      return true;
    },
    approve(lineId) {
      if (stopped || line === undefined || line.id !== lineId || line.state !== 'pending') return false;
      if (timers.now() >= line.until) return false;
      deps.record({ state: 'approved', lineId });
      ready(line);
      schedule(limits.pauseMs - (timers.now() - lastHeard));
      return true;
    },
    said(text) {
      spoken.add(plain(text));
    },
    stop() {
      if (stopped) return;
      stopped = true;
      if (pauseTimer !== undefined) timers.clearTimeout(pauseTimer);
      if (line !== undefined) {
        const held = line;
        clear(held);
        drop('quiet', held);
      }
    },
    lines: () => count,
  };
}
