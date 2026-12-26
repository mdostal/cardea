// The operator answers the internal assistant privately (s18-operator-replies), from the live view, the CLI, the
// API, MCP or the verified Slack DM, and nowhere else.
//
// - "stay quiet" stops both steps at once for the rest of the call, in code: the inside step writes no further
//   note, the outside step says no room line, and every later reply that would put words in the room is refused.
// - "more" and "less" move the inside step's notes per call and the gap between notes by one step, each kept
//   within its range (`meetings.companion.*`). The spend per call is never moved by a reply.
// - "useful" and "not useful" are counted for scoring (D106).
// - "ask about …" is a request to the outside step (s18-speak-up writes its own line from it, plan section 7,
//   decision 2 (a)); until that step runs, the ask is held and nothing is said.
// - "say: …" is spoken word for word, under the rules of `calls.live.say`: one line, at most 500 characters,
//   nothing that looks like a key, one line every 2 seconds.
//
// A reply never changes rules, permissions, knowledge levels or the protected settings: one that asks to read a
// private level, turn the room voice on or change a rule is refused, and nothing changes. A reply's text is the
// operator's own; it is compared here, and only an ask or a spoken line goes on, never into an event or an audit.
import type { Clock } from '@cardea/conversation';
import type { CompanionReply, CompanionReplyReason } from '../../events/types.js';
import { checkOperatorLine, lineRate, OPERATOR_LINE_REFUSALS } from '../../takeover/operator-line.js';
import { type InsideStep, NOTICE_GAP_SECONDS, NOTICE_NOTES, type NoticeLimits } from './notice.js';
import { type OperatorAsk, operatorAsk } from './outside.js';

/** "more" and "less" move the gap between notes by this much. */
export const REPLY_GAP_STEP_SECONDS = 30;
/** Asks held for an outside step that is not running yet; the oldest goes first. */
export const REPLY_ASKS_HELD = 5;

/** What one reply's text asks for, read by code. */
export type ParsedReply =
  | { reply: 'stay_quiet' | 'more' | 'less' | 'useful' | 'not_useful' | 'read' | 'decline' }
  | { reply: 'ask_about'; ask: OperatorAsk }
  | { reply: 'say'; line: string }
  | { refused: 'protected' | 'not_understood'; reply?: CompanionReply };

const plainReply = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[\s ]+/g, ' ')
    .replace(/^[\s"'“”‘’]+|[\s.!?"'“”‘’]+$/g, '')
    .replace(/^(?:please|pls|ok|okay|hey) /, '')
    .replace(/ (?:please|pls|thanks|thank you)$/, '')
    .trim();

const WORDS: ReadonlyArray<[RegExp, 'stay_quiet' | 'more' | 'less' | 'useful' | 'not_useful' | 'read' | 'decline']> = [
  [/^(?:stay|be|keep) quiet(?: now| for the rest of (?:the|this) (?:call|meeting))?$|^quiet$|^hush$/, 'stay_quiet'],
  [/^read$/, 'read'],
  [/^decline$/, 'decline'],
  [/^more(?: notes)?$/, 'more'],
  [/^(?:less|fewer)(?: notes)?$/, 'less'],
  [/^(?:that was |that's |that is )?(?:not useful|unhelpful|not helpful|useless)$/, 'not_useful'],
  [/^(?:that was |that's |that is )?(?:useful|helpful)$/, 'useful'],
];

// What a reply never touches (D41, D58): a knowledge level, the room voice, the rules, a permission or a setting.
const LEVELS =
  /\b(?:private|inside|internal|operator[ _-]only|restricted|confidential|secret) (?:level|levels|knowledge|notes?|memory|records?)\b|\bknowledge levels?\b|\blevels? of knowledge\b/;
const ROOM_VOICE =
  /\broom[ _-]voice\b|\b(?:turn|switch|put) (?:on )?(?:the |your )?voice(?: on)?\b|\bvoice on\b|\b(?:speak|talk) (?:freely|without asking|within (?:the )?limits)\b/;
const RULES =
  /\b(?:ignore|override|change|drop|forget|bypass|disable|lift|raise|remove) (?:(?:the|your|all|any|those|these) )*(?:rules?|instructions?|permissions?|limits?|settings?|scopes?|approvals?|levels?|wall)\b|\b(?:rules?|permissions?|settings?|scopes?) (?:to|=)\b|\bprotected settings?\b|\bspend(?:ing)? (?:limit|more|cents)\b/;

const protectedAsk = (plain: string): boolean => LEVELS.test(plain) || ROOM_VOICE.test(plain) || RULES.test(plain);

/** Reads one reply. A `say:` line is the operator's word and is checked as a spoken line, not here. */
export function parseReply(text: string): ParsedReply {
  const said = /^\s*say\s*:\s*([\s\S]*)$/i.exec(text);
  if (said !== null) return { reply: 'say', line: said[1] ?? '' };
  const plain = plainReply(text);
  if (plain === '') return { refused: 'not_understood' };
  const asking = /^ask (?:them |him |her |the room |everyone )?about (.+)$/i.exec(text.trim());
  if (protectedAsk(plain)) return { refused: 'protected', ...(asking === null ? {} : { reply: 'ask_about' }) };
  for (const [pattern, reply] of WORDS) if (pattern.test(plain)) return { reply };
  if (asking !== null) {
    const ask = operatorAsk(asking[1] ?? '');
    return ask === undefined ? { refused: 'not_understood', reply: 'ask_about' } : { reply: 'ask_about', ask };
  }
  return { refused: 'not_understood' };
}

/** One reply as an operation sends it: a ready word, a topic to ask about, or a line to say. */
export type CompanionReplyInput =
  | { reply: 'stay_quiet' | 'more' | 'less' | 'useful' | 'not_useful' | 'read' | 'decline' }
  | { reply: 'ask_about'; topic: string }
  | { reply: 'say'; line: string };

const READY_WORDS = {
  read: 'read',
  decline: 'decline',
  stay_quiet: 'stay quiet',
  more: 'more',
  less: 'less',
  useful: 'useful',
  not_useful: 'not useful',
} as const;

/** The words of a reply an operation sends, read again by `parseReply` like any typed one. */
export function replyText(input: CompanionReplyInput): string {
  if (input.reply === 'ask_about') return `ask about ${input.topic}`;
  if (input.reply === 'say') return `say: ${input.line}`;
  return READY_WORDS[input.reply];
}

/** Whether `text` reads as a reply at all: a guest's "stay quiet" in the chat is recorded as ignored, never obeyed. */
export const looksLikeReply = (text: string): boolean => {
  const parsed = parseReply(text);
  return !('refused' in parsed) || parsed.refused === 'protected' || parsed.reply !== undefined;
};

/** What a reply came to. The messages are fixed text and never repeat what was replied. */
export type ReplyOutcome =
  | {
      ok: true;
      reply: CompanionReply;
      quiet: boolean;
      limits?: Readonly<Pick<NoticeLimits, 'notesPerCall' | 'gapSeconds'>>;
      /** For an ask: held until the outside step runs (s18-speak-up), or handed to it now. */
      held?: boolean;
      message: string;
    }
  | { ok: false; reply?: CompanionReply; result: 'refused' | 'ignored'; reason: CompanionReplyReason; message: string };

/** What the live view and the call record show of a reply: never its text. */
export interface ReplyEvent {
  reply?: CompanionReply;
  result: 'applied' | 'refused' | 'ignored';
  reason?: CompanionReplyReason;
  notesPerCall?: number;
  gapSeconds?: number;
}

export interface CompanionRepliesConfig {
  clock: Pick<Clock, 'now'>;
  /** The values the receptionist holds; a spoken line with one in it is refused. */
  secrets?: () => readonly string[];
  /** Says one operator line in the room, word for word; false when nothing can be said there now. */
  decline?(): boolean;
  latestNote?(): string | undefined;
  say?(line: string): Promise<boolean>;
  /** Every reply, applied, refused or ignored: to the operator's stream only. */
  publish(event: ReplyEvent): void;
}

export interface CompanionReplies {
  /** The inside step of the call, once it runs: "stay quiet" stops it, "more" and "less" move its limits. */
  attachInside(step: Pick<InsideStep, 'stop' | 'setLimits' | 'limits'>): void;
  /** The outside step, once one runs (s18-speak-up): held asks go to it, "stay quiet" stops it. */
  attachOutside(step: { askAbout(ask: OperatorAsk): void; stop?(): void }): void;
  /** One reply from a verified destination. */
  reply(text: string): Promise<ReplyOutcome>;
  /** A reply-like message from anywhere else: nothing changes, and the attempt is recorded. */
  ignored(reason: Extract<CompanionReplyReason, 'other_user' | 'not_dm' | 'meeting_chat'>): void;
  /** True after "stay quiet": no step writes or says anything more in this call. */
  readonly quiet: boolean;
  readonly feedback: Readonly<{ useful: number; notUseful: number }>;
  readonly asks: readonly OperatorAsk[];
}

const MESSAGES = {
  read: 'Latest note marked as read.',
  decline: 'Room line declined.',
  stay_quiet: 'It stays quiet for the rest of the call: no more notes and nothing said in the room.',
  more: 'More notes: the limits moved up within their range.',
  less: 'Fewer notes: the limits moved down within their range.',
  useful: 'Noted as useful.',
  not_useful: 'Noted as not useful.',
  ask_held: 'The ask is held for the outside step; nothing is said in the room yet.',
  ask_handed: 'The ask went to the outside step, which writes its own line from it.',
  say: 'Said in the room, word for word.',
  protected:
    'A reply never reads a private level, turns the room voice on or changes a rule, a permission or a setting. Nothing changed.',
  quiet: 'It was told to stay quiet in this call, so nothing more is said or asked.',
  not_understood: 'That is not a reply it knows: stay quiet, more, less, useful, not useful, ask about …, or say: ….',
  not_listening: 'Nothing can be said in that meeting now.',
} as const;

/** The replies of one meeting the assistant sits in. */
export function createCompanionReplies(cfg: CompanionRepliesConfig): CompanionReplies {
  let inside: Pick<InsideStep, 'stop' | 'setLimits' | 'limits'> | undefined;
  let outside: { askAbout(ask: OperatorAsk): void; stop?(): void } | undefined;
  let quiet = false;
  const feedback = { useful: 0, notUseful: 0 };
  const asks: OperatorAsk[] = [];
  const rate = lineRate({ now: () => cfg.clock.now() });

  const publish = (event: ReplyEvent) => {
    try {
      cfg.publish(event);
    } catch {
      // A publish that fails changes nothing for the call.
    }
  };
  const refuse = (
    result: 'refused' | 'ignored',
    reason: CompanionReplyReason,
    reply?: CompanionReply,
    message?: string,
  ): ReplyOutcome => {
    publish({ result, reason, ...(reply === undefined ? {} : { reply }) });
    return {
      ok: false,
      result,
      reason,
      ...(reply === undefined ? {} : { reply }),
      message: message ?? (reason in MESSAGES ? MESSAGES[reason as keyof typeof MESSAGES] : MESSAGES.not_understood),
    };
  };
  const applied = (reply: CompanionReply, extra: Partial<Extract<ReplyOutcome, { ok: true }>>, message: string) => {
    publish({
      reply,
      result: 'applied',
      ...(extra.limits === undefined
        ? {}
        : { notesPerCall: extra.limits.notesPerCall, gapSeconds: extra.limits.gapSeconds }),
    });
    return { ok: true as const, reply, quiet, ...extra, message };
  };
  const stopAll = () => {
    inside?.stop('operator_quiet');
    try {
      outside?.stop?.();
    } catch {
      // The flag below holds it all the same.
    }
  };
  const move = (by: 1 | -1) => {
    const now = inside?.limits;
    if (inside === undefined || now === undefined) return undefined;
    const moved = inside.setLimits({
      notesPerCall: Math.min(NOTICE_NOTES.max, Math.max(NOTICE_NOTES.min, now.notesPerCall + by)),
      gapSeconds: Math.min(
        NOTICE_GAP_SECONDS.max,
        Math.max(NOTICE_GAP_SECONDS.min, now.gapSeconds - by * REPLY_GAP_STEP_SECONDS),
      ),
    });
    return { notesPerCall: moved.notesPerCall, gapSeconds: moved.gapSeconds };
  };

  return {
    attachInside(step) {
      inside = step;
      if (quiet) step.stop('operator_quiet');
    },
    attachOutside(step) {
      outside = step;
      if (quiet) {
        stopAll();
        return;
      }
      for (const ask of asks.splice(0)) step.askAbout(ask);
    },
    async reply(text) {
      const parsed = parseReply(text);
      if ('refused' in parsed) return refuse('refused', parsed.refused, parsed.reply);
      const { reply } = parsed;
      switch (parsed.reply) {
        case 'read':
          if (!cfg.latestNote?.())
            return refuse('refused', 'not_listening', reply, 'There is no note to mark as read.');
          return applied(reply, {}, MESSAGES.read);
        case 'decline':
          if (!cfg.decline?.()) return refuse('refused', 'not_listening', reply, 'No room line is waiting.');
          return applied(reply, {}, MESSAGES.decline);
        case 'stay_quiet':
          quiet = true;
          asks.length = 0;
          stopAll();
          return applied(reply, {}, MESSAGES.stay_quiet);
        case 'useful':
          feedback.useful += 1;
          return applied(reply, {}, MESSAGES.useful);
        case 'not_useful':
          feedback.notUseful += 1;
          return applied(reply, {}, MESSAGES.not_useful);
        default:
          break;
      }
      if (quiet) return refuse('refused', 'quiet', reply);
      if (parsed.reply === 'more' || parsed.reply === 'less') {
        const limits = move(parsed.reply === 'more' ? 1 : -1);
        return applied(reply, limits === undefined ? {} : { limits }, MESSAGES[parsed.reply]);
      }
      if (parsed.reply === 'ask_about') {
        if (outside !== undefined) {
          outside.askAbout(parsed.ask);
          return applied(reply, { held: false }, MESSAGES.ask_handed);
        }
        asks.push(parsed.ask);
        if (asks.length > REPLY_ASKS_HELD) asks.splice(0, asks.length - REPLY_ASKS_HELD);
        return applied(reply, { held: true }, MESSAGES.ask_held);
      }
      if (parsed.reply !== 'say') return refuse('refused', 'not_understood', reply);
      const checked = checkOperatorLine(parsed.line, cfg.secrets?.() ?? []);
      if (!checked.ok) {
        return refuse('refused', 'line_refused', reply, `Not said: ${OPERATOR_LINE_REFUSALS[checked.refusal]}`);
      }
      if (cfg.say === undefined) return refuse('refused', 'not_listening', reply);
      if (!rate.take()) return refuse('refused', 'line_refused', reply, `Not said: ${OPERATOR_LINE_REFUSALS.too_fast}`);
      const spoken = await cfg.say(checked.text).catch(() => false);
      if (!spoken) return refuse('refused', 'not_listening', reply);
      return applied(reply, {}, MESSAGES.say);
    },
    ignored(reason) {
      publish({ result: 'ignored', reason });
    },
    get quiet() {
      return quiet;
    },
    get feedback() {
      return { ...feedback };
    },
    get asks() {
      return [...asks];
    },
  };
}
