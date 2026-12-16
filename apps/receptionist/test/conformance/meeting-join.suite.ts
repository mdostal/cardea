// The meeting-join conformance suite (j3-meeting-join-contract, plan section 4.1): every rule of the
// meeting-join contract a joiner can break. It drives a joiner through the subject file the joiner
// supplies (one file under `meeting-joiners/`), over a fake platform, never a network. The cases for
// an ability run only when the subject declares it. The runner's own rules (order, fallback, the
// bounded wait, the announcement) are tested on the runner, not here.
import { defineConformance, type Harness } from '@cardea/conversation/testing';
import type { expect } from 'vitest';
import {
  type JoinerAbilities,
  JoinerAbilitiesSchema,
  type JoinFailure,
  type JoinRefusal,
  type JoinResult,
  JoinResultSchema,
  type MeetingJoiner,
  type MeetingJoinTarget,
  MeetingJoinTargetSchema,
  type MeetingStateSignal,
  type MeetingUtterance,
} from '../../src/contracts/index.js';

/** One outcome a subject can make its fake platform produce. */
export type JoinOutcome = 'joined' | JoinRefusal | JoinFailure;

/** A joiner over its fake platform, as the suite drives it. */
export interface MeetingJoinSubject {
  readonly joiner: MeetingJoiner;
  /** A target the joiner takes. */
  readonly target: MeetingJoinTarget;
  /** Calls made to the platform so far. */
  platformCalls(): number;
  /** Leaves that reached the platform so far. */
  platformLeaves(): number;
  /** Makes the next `join` settle with this outcome. */
  next(outcome: JoinOutcome): void;
  /** Makes the next `join` stay open (in the lobby, or connecting) until admitted or aborted. */
  hold(): void;
  /** Lets a held join in (`can_wait`). */
  admit?(): void;
  /** Someone in the meeting speaks (`labels_speakers`; text media). */
  speak?(text: string, speaker: string): void;
  /** Someone joins the meeting (`reports_participants`). */
  participantJoins?(): void;
  dispose(): Promise<void>;
}

/** What a subject file under `meeting-joiners/` exports as `subject`. */
export interface MeetingJoinSubjectFile {
  id: string;
  abilities: JoinerAbilities;
  /** The outcomes the fake platform can produce; at least `joined`. */
  outcomes: readonly JoinOutcome[];
  /**
   * One beat of the suite's waits. Left out, a beat is one turn of the event loop, which is all a fake
   * platform in this process needs. A subject whose platform is a real page in a browser gives a real wait.
   */
  beat?(): Promise<void>;
  create(): Promise<MeetingJoinSubject>;
}

export const MEETING_JOIN_CASES = Object.freeze({
  abilities: 'abilities are declared and match the instance',
  canJoin: 'canJoin makes no call',
  settles: 'join settles with one of the three results and a reason from the table',
  noText: 'no result carries text from the platform',
  abort: 'abort and leave are safe to repeat',
  wait: 'waiting is reported while join is open, never as a result',
  speakers: 'a speaker label is carried as data with the utterance',
  participants: 'a participant joining is reported as a state',
});

const MEETING_ID = 'meeting-conformance-0001';

/** The suite's waits, in beats of the subject's platform. */
function waits(beat: () => Promise<void> = () => new Promise<void>((resolve) => setImmediate(resolve))) {
  async function ticks(n = 20): Promise<void> {
    for (let i = 0; i < n; i += 1) await beat();
  }

  /** Settles `promise` within a bounded number of ticks, or fails naming what did not settle. */
  async function within<T>(promise: Promise<T>, what: string, n = 200): Promise<T> {
    let done = false;
    let value: T | undefined;
    let error: { e: unknown } | undefined;
    promise.then(
      (v) => {
        done = true;
        value = v;
      },
      (e) => {
        done = true;
        error = { e };
      },
    );
    for (let i = 0; i < n && !done; i += 1) await ticks(1);
    if (!done) throw new Error(`${what} did not settle`);
    if (error) throw error.e;
    return value as T;
  }
  return { ticks, within };
}

function request(subject: MeetingJoinSubject, signal = new AbortController().signal, onWaiting = () => {}) {
  return { meetingId: MEETING_ID, target: subject.target, signal, onWaiting };
}

/** Keys a settled result may carry: the state and an enum, or the media. */
function checkResult(h: Harness<typeof expect>, result: JoinResult): void {
  h.expect(JoinResultSchema.safeParse(result).success).toBe(true);
  if (result.state !== 'joined') h.expect(Object.keys(result).sort()).toEqual(['reason', 'state']);
}

export function meetingJoinConformance(file: MeetingJoinSubjectFile, h: Harness<typeof expect>): void {
  const { ticks, within } = waits(file.beat ? () => (file.beat as () => Promise<void>)() : undefined);
  const run = defineConformance('meeting join', (adapter, hh: Harness<typeof expect>) => {
    const subject = async () => (await adapter()) as MeetingJoinSubject;

    hh.it(MEETING_JOIN_CASES.abilities, async () => {
      const s = await subject();
      hh.expect(JoinerAbilitiesSchema.parse(file.abilities)).toEqual(file.abilities);
      hh.expect(s.joiner.abilities).toEqual(file.abilities);
      hh.expect(MeetingJoinTargetSchema.safeParse(s.target).success).toBe(true);
      hh.expect(file.outcomes).toContain('joined');
    });

    hh.it(MEETING_JOIN_CASES.canJoin, async () => {
      const s = await subject();
      const before = s.platformCalls();
      hh.expect(s.joiner.canJoin(s.target)).toBe(true);
      hh.expect(typeof s.joiner.canJoin({ ...s.target, platform: 'unknown' })).toBe('boolean');
      hh.expect(s.platformCalls()).toBe(before);
    });

    hh.it(MEETING_JOIN_CASES.settles, async () => {
      for (const outcome of file.outcomes) {
        const s = await subject();
        s.next(outcome);
        const result = await within(s.joiner.join(request(s)), `join (${outcome})`);
        checkResult(hh, result);
        if (outcome === 'joined') {
          hh.expect(result.state).toBe('joined');
          if (result.state === 'joined') await result.media.close();
        } else {
          hh.expect(result.state === 'joined' ? undefined : result.reason).toBe(outcome);
        }
        await s.joiner.leave(MEETING_ID, 'outcome');
      }
    });

    hh.it(MEETING_JOIN_CASES.noText, async () => {
      for (const outcome of file.outcomes) {
        const s = await subject();
        s.next(outcome);
        const result = await within(s.joiner.join(request(s)), `join (${outcome})`);
        // A strict parse refuses any extra field; a media carries no text besides its kind.
        hh.expect(JoinResultSchema.safeParse(result).success).toBe(true);
        if (result.state === 'joined') {
          for (const [key, value] of Object.entries(result.media)) {
            if (key !== 'kind') hh.expect(typeof value, key).not.toBe('string');
          }
          await result.media.close();
        } else {
          hh.expect(JSON.stringify(result)).toBe(JSON.stringify({ state: result.state, reason: result.reason }));
        }
      }
    });

    hh.it(MEETING_JOIN_CASES.abort, async () => {
      const s = await subject();
      s.hold();
      const abort = new AbortController();
      const joining = s.joiner.join(request(s, abort.signal));
      await ticks();
      abort.abort();
      const result = await within(joining, 'join after abort');
      checkResult(hh, result);
      if (result.state === 'joined') await result.media.close();
      await s.joiner.leave(MEETING_ID, 'cancelled');
      const after = s.platformLeaves();
      await hh.expect(s.joiner.leave(MEETING_ID, 'cancelled')).resolves.toBeUndefined();
      hh.expect(after).toBe(1);
      hh.expect(s.platformLeaves()).toBe(1);
    });

    if (file.abilities.can_wait) {
      hh.it(MEETING_JOIN_CASES.wait, async () => {
        const s = await subject();
        s.hold();
        let waiting = 0;
        const onWaiting = () => {
          waiting += 1;
        };
        const joining = s.joiner.join(request(s, new AbortController().signal, onWaiting));
        await ticks();
        hh.expect(waiting).toBeGreaterThanOrEqual(1);
        s.admit?.();
        const result = await within(joining, 'join after admit');
        checkResult(hh, result);
        hh.expect(result.state).toBe('joined');
        if (result.state === 'joined') await result.media.close();
      });
    }

    if (file.abilities.labels_speakers) {
      hh.it(MEETING_JOIN_CASES.speakers, async () => {
        const s = await subject();
        s.next('joined');
        const result = await within(s.joiner.join(request(s)), 'join');
        hh.expect(result.state).toBe('joined');
        if (result.state !== 'joined' || result.media.kind !== 'text') return;
        const heard: MeetingUtterance[] = [];
        result.media.onUtterance((u) => void heard.push(u));
        s.speak?.('Shall we start?', 'Example Person');
        await ticks();
        hh.expect(heard).toEqual([{ text: 'Shall we start?', speaker: 'Example Person' }]);
        await result.media.close();
      });
    }

    if (file.abilities.reports_participants) {
      hh.it(MEETING_JOIN_CASES.participants, async () => {
        const s = await subject();
        s.next('joined');
        const result = await within(s.joiner.join(request(s)), 'join');
        hh.expect(result.state).toBe('joined');
        if (result.state !== 'joined') return;
        const states: MeetingStateSignal[] = [];
        result.media.onState((signal) => void states.push(signal));
        s.participantJoins?.();
        await ticks();
        hh.expect(states).toContain('participant_joined');
        await result.media.close();
      });
    }
  });
  run({ id: file.id, create: () => file.create() }, h);
}
