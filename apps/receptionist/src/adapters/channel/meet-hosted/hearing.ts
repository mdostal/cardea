// From the service's events to what somebody said and who is there (J3.105). The service does not say
// that events arrive in order or once, so neither is assumed: what is final is held for a moment, put
// in order by when it was said, and used once. Names are data; an address or anything else the service
// adds about a participant is not read.
import { z } from 'zod';
import type { MeetingStateSignal, MeetingUtterance } from '../../../contracts/index.js';
import type { BotEvent } from './bots.js';
import type { JoinerClock } from './clock.js';

/** The events asked for. Partial transcripts and the chat are not. */
export const HEARD_EVENTS = Object.freeze(['transcript.data', 'participant_events.join', 'participant_events.leave']);

/** How long something said is held for what was said before it. */
export const HOLD_MS = 500;

const TEXT_MAX = 4_000;
const SPEAKER_MAX = 120;

const Participant = z.object({ id: z.union([z.number(), z.string()]), name: z.string().nullish() });
const Said = z.object({
  words: z.array(z.object({ text: z.string(), start_timestamp: z.object({ relative: z.number() }) })).min(1),
  participant: Participant,
});
const Moved = z.object({ participant: Participant });

export interface Hearing {
  guests(): number;
  names(): string[];
  take(event: BotEvent): void;
  stop(): void;
}

export function createHearing(deps: {
  ownName: string;
  clock: JoinerClock;
  heard(utterance: MeetingUtterance): void;
  state(signal: MeetingStateSignal): void;
  /** How many people are there besides the bot, after a change. */
  people?(others: number): void;
}): Hearing {
  const { clock, ownName } = deps;
  const used = new Set<string>();
  const people = new Map<string, string>();
  let held: { at: number; utterance: MeetingUtterance }[] = [];
  let timer: unknown;

  const release = () => {
    timer = undefined;
    const ready = held.sort((a, b) => a.at - b.at);
    held = [];
    for (const { utterance } of ready) deps.heard(utterance);
  };

  function said(data: unknown): void {
    const parsed = Said.safeParse(data);
    if (!parsed.success) return;
    const { words, participant } = parsed.data;
    const text = words
      .map((word) => word.text)
      .join(' ')
      .trim()
      .slice(0, TEXT_MAX);
    const at = words[0]?.start_timestamp.relative ?? 0;
    const key = JSON.stringify([participant.id, at, text]);
    if (text === '' || participant.name === ownName || used.has(key)) return;
    used.add(key);
    const speaker = participant.name?.slice(0, SPEAKER_MAX);
    held.push({ at, utterance: { text, ...(speaker ? { speaker } : {}) } });
    timer ??= clock.setTimeout(release, HOLD_MS);
  }

  function moved(data: unknown, here: boolean): void {
    const parsed = Moved.safeParse(data);
    if (!parsed.success || parsed.data.participant.name === ownName) return;
    const id = String(parsed.data.participant.id);
    if (here) {
      if (people.has(id)) return;
      people.set(id, parsed.data.participant.name?.trim().slice(0, SPEAKER_MAX) ?? '');
      deps.state('participant_joined');
    } else {
      if (!people.delete(id)) return;
      deps.state(people.size === 0 ? 'alone' : 'participant_left');
    }
    deps.people?.(people.size);
  }

  return {
    guests: () => people.size,
    names: () => Array.from(people.values()).filter(Boolean),
    take({ event, data }) {
      if (event === 'transcript.data') said(data);
      else if (event === 'participant_events.join') moved(data, true);
      else if (event === 'participant_events.leave') moved(data, false);
    },
    stop() {
      clock.clearTimeout(timer);
      held = [];
    },
  };
}
