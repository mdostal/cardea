// Cover for me in a running meeting (s19-ask-first): turns what the ask controller decides into what the
// operator sees and what the meeting does.
//
// - the ask goes to the live view (a `meeting.cover` event), a push of kind `cover` whose body is the
//   meeting id only (D77, D92), and a notice with a link on the operator's own channels. A push or a
//   notice that fails changes nothing: the start at N stands, and the live view is the record;
// - a start is its event, then `stepIn`: the meeting hosts for the operator (s19-step-in). Somebody in the
//   room can stop that (`stopHosting`), which is published as `stopped` with `room_stop`;
// - cancel says one fixed line in the room, then leaves. The calendar is never touched;
// - the operator arriving while it hosts (seen, or a button) is a hand-back (s19-hand-back): an event that
//   carries the catch-up as untrusted text for the live view, only "catch-up ready" and a link on a notice
//   channel (decision 6 (a)), and `handBack`, which lets the turn play out and says the status line. `carry_on`
//   from the operator's surfaces hosts again with no new opening.
//
// Answers come only from the operator's surfaces (G2): `meetings.cover.reply` on the CLI, API, MCP, the
// live view and a push. Nothing here reads text written back to a notice, or anything said in the room.
import { type MeetingCoverEvent, untrustedText } from '../../events/types.js';
import { type CoverAsk, type CoverClock, type CoverSay, coverAskLine, coverCancelLine, createCoverAsk } from './ask.js';
import { catchUpNotice, type HandBackBy } from './hand-back.js';
import type { OperatorPresence } from './presence.js';

export interface CoverLiveDeps {
  meetingId: string;
  /** The scheduled start; for a meeting joined by hand, when it was joined. */
  startsAt: number;
  afterMinutes: number;
  said?: CoverSay;
  /** The invitation's title, said only to the operator; never in an event. */
  title?: string;
  timeZone: string;
  /** The operator's name as the assistant says it in the room. */
  spokenName: string;
  clock: CoverClock;
  /** The live view's event, published for the receptionist. */
  publish(event: Pick<MeetingCoverEvent, 'meetingId' | 'type' | 'data' | 'untrusted'>): void;
  /** A push of kind `cover` with the meeting id; may reject, which changes nothing. */
  push?(meetingId: string): Promise<void>;
  /** One line on the operator's notice channels; may reject, which changes nothing. */
  notify?(text: string): Promise<void>;
  /** The link a notice carries to the meeting in the operator UI, when the operator UI has an address. */
  link?(meetingId: string): string | undefined;
  /** Says one line in the room. */
  speak(line: string): Promise<void>;
  /** Leaves the meeting because the operator asked. */
  leave(): Promise<void>;
  /** It stands in now (s19-step-in): the meeting hosts for the operator and says its opening. */
  stepIn?(): void;
  /**
   * It hands back (s19-hand-back): the meeting lets the turn play out, says the status line and goes back to
   * notes. Returns the catch-up for the live view; undefined where there is none.
   */
  handBack?(by: HandBackBy): string | undefined;
  /** It carries on hosting after a hand-back, with no new opening. */
  carryOn?(): void;
  /** Receives failures, never anything that was said. */
  warn(error: unknown, message: string): void;
}

/** The people waiting for the operator: none once the operator is taken to be in the room (s19-operator-presence). */
export function waitingForOperator(others: number, presence: Pick<OperatorPresence, 'current'> | undefined): number {
  return presence?.current()?.state === 'present' ? 0 : others;
}

export function attachCoverAsk(deps: CoverLiveDeps): CoverAsk {
  const { meetingId } = deps;
  let ask: CoverAsk | undefined;
  const event = (data: MeetingCoverEvent['data'], untrusted?: MeetingCoverEvent['untrusted']): void => {
    try {
      deps.publish({ meetingId, type: 'meeting.cover', data, ...(untrusted === undefined ? {} : { untrusted }) });
    } catch (error) {
      deps.warn(error, 'a cover event could not be published');
    }
  };
  const counts = (): Pick<MeetingCoverEvent['data'], 'waiting' | 'startsAtMs' | 'waitsLeft'> => {
    const status = ask?.status();
    return {
      waiting: Math.min(status?.waiting ?? 0, 999),
      startsAtMs: Math.max(0, Math.round(status?.startsAt ?? deps.startsAt)),
      waitsLeft: status?.waitsLeft ?? 0,
    };
  };
  let cancelled = false;
  ask = createCoverAsk({
    clock: deps.clock,
    startsAt: deps.startsAt,
    afterMinutes: deps.afterMinutes,
    ...(deps.said === undefined ? {} : { said: deps.said }),
    on(decision) {
      switch (decision.type) {
        case 'asked': {
          event({
            step: 'asked',
            ...counts(),
            waiting: Math.min(decision.waiting, 999),
            startsAtMs: Math.max(0, Math.round(decision.startsAt)),
            offers: [...decision.offers],
          });
          deps.push?.(meetingId).catch((error: unknown) => deps.warn(error, 'the cover push could not be sent'));
          const line = coverAskLine(decision.waiting, deps.title, decision.startsAt, deps.timeZone);
          const link = deps.link?.(meetingId);
          deps
            .notify?.(link === undefined ? line : `${line} ${link}`)
            .catch((error: unknown) => deps.warn(error, 'the cover notice could not be sent'));
          return;
        }
        case 'started':
          event({ step: 'started', ...counts(), why: decision.why });
          try {
            deps.stepIn?.();
          } catch (error) {
            deps.warn(error, 'it could not step in');
          }
          return;
        case 'notes':
          event({ step: 'stopped', ...counts(), why: decision.why });
          return;
        case 'handed_back': {
          let catchUp: string | undefined;
          try {
            catchUp = deps.handBack?.(decision.by);
          } catch (error) {
            deps.warn(error, 'it could not hand back');
          }
          event(
            {
              step: 'handed_back',
              ...counts(),
              why: 'hand_back',
              by: decision.by,
              atMs: Math.max(0, Math.round(decision.at)),
            },
            catchUp === undefined || catchUp === '' ? undefined : { catchUp: untrustedText(catchUp, 'summary') },
          );
          // A notice channel gets no meeting content: only that the catch-up is ready, and the link to it.
          deps
            .notify?.(catchUpNotice(deps.link?.(meetingId)))
            .catch((error: unknown) => deps.warn(error, 'the catch-up notice could not be sent'));
          return;
        }
        case 'carried_on':
          event({ step: 'carried_on', ...counts(), why: 'carry_on', atMs: Math.max(0, Math.round(decision.at)) });
          try {
            deps.carryOn?.();
          } catch (error) {
            deps.warn(error, 'it could not carry on');
          }
          return;
        case 'cancelled': {
          event({ step: 'stopped', ...counts(), why: 'cancel' });
          if (cancelled) return;
          cancelled = true;
          void (async () => {
            await deps
              .speak(coverCancelLine(deps.spokenName))
              .catch((error: unknown) => deps.warn(error, 'the cancel line could not be said'));
            await deps.leave().catch((error: unknown) => deps.warn(error, 'the meeting could not be left'));
          })();
          return;
        }
      }
    },
  });
  const attached = ask;
  return {
    people: (others) => attached.people(others),
    reply(answer) {
      const result = attached.reply(answer);
      if (result.ok) event({ step: 'reply', ...counts(), answer });
      return result;
    },
    say(word) {
      const result = attached.say(word);
      if (result.ok) event({ step: 'reply', ...counts(), answer: word });
      return result;
    },
    status: () => attached.status(),
    stopHosting: () => attached.stopHosting(),
    listenOnly: () => attached.listenOnly(),
    handBack: (by) => attached.handBack(by),
    handedBack: () => attached.handedBack(),
    close: () => attached.close(),
  };
}
