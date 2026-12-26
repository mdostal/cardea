// One turn of the setup chat (PANT-3394), on the interview's engine (intake/host.ts): one model call, no tools,
// the same guard and monitor. The model writes down what was said and words a reply; code here decides what goes
// in the draft, which question may be asked, and which of its sentences are true enough to be said.
import {
  buildModelInput,
  type ContentPart,
  type ConversationLimits,
  firstNumberLimits,
  type HistoryMessage,
  type LlmAdapter,
  LlmError,
  type LlmErrorKind,
  type LlmRequest,
  type LlmResponse,
  memoryPart,
  systemNotice,
  type Turn,
  type TurnDecision,
} from '@cardea/conversation';
import { z } from 'zod';
import { asksSomething, sentences, takesLeave } from '../intake/hearing.js';
import type { IntakeRun } from '../intake/host.js';
import { wordsIn } from '../intake/lines.js';
import { withoutSecrets } from '../intake/secrets.js';
import { plain } from '../meetings/behaviour/text.js';
import {
  change,
  DEFAULT_KIND,
  DEFAULT_MANNER,
  DEFAULT_NAME,
  type DraftChange,
  DraftError,
  fillDefaults,
  GAPS,
  type Gap,
  gapKey,
  gapsOf,
  questionFor,
  ROLE_KINDS,
  remove,
  type SetupDraft,
  settle,
} from './draft.js';
import {
  FAILED_LINES,
  GUESSED_LINE,
  NO_ANSWER_LINE,
  NOTED,
  NOTHING_CHANGED_LINE,
  READY_AGAIN,
  READY_LINE,
  SETUP_LINES,
  SETUP_SECRET_LINE,
} from './lines.js';
import { changedLine, changedParts, fillJobs, hear, laterLine, noteLater, snapshot } from './heard.js';
import { SETUP_FACTS, setupRules } from './rules-text.js';

const SAY_MAX = 600;
const MODEL_TIMEOUT_MS = 30_000;
/** How much of the chat the model reads again. */
const HISTORY_LINES = 24;

/** The limits of one typed turn; how long a whole chat may get is the store's (`CHAT_LINES_MAX`). */
export const SETUP_LIMITS: Readonly<ConversationLimits> = Object.freeze({
  ...firstNumberLimits,
  maxOutputCharsPerTurn: SAY_MAX,
  maxTokensPerTurn: 4000,
  maxDurationMs: 5 * 60_000,
  maxSilenceMs: 5 * 60_000,
});

const ChangeSchema = z.strictObject({
  what: z.enum(['company', 'assistant', 'role']),
  id: z.string(),
  name: z.string(),
  manner: z.string(),
  character: z.string(),
  // Not an empty string: a provider may refuse a schema with an empty choice in it.
  kind: z.enum(['unknown', ...ROLE_KINDS]),
  job: z.string(),
  assistants: z.array(z.string()),
  sure: z.boolean(),
});

/**
 * What the model answers each turn. It carries no lengths: Google refuses a schema with limits on nested lists
 * ("too many states for serving"), so `within` holds the answer to them afterwards.
 */
export const SetupDecisionSchema = z.strictObject({
  changes: z.array(ChangeSchema),
  drop: z.array(z.string()),
  asks: z.enum(['none', ...GAPS]),
  answers: z.boolean(),
  pause: z.boolean(),
  just_do_it: z.boolean(),
  say: z.string(),
});
export type SetupDecision = z.infer<typeof SetupDecisionSchema>;

/** The answer cut to what a turn may hold. */
export const within = (given: SetupDecision): SetupDecision => ({
  ...given,
  changes: given.changes.slice(0, 24).map((one) => ({
    ...one,
    id: one.id.slice(0, 80),
    name: one.name.slice(0, 200),
    manner: one.manner.slice(0, 1000),
    character: one.character.slice(0, 2000),
    job: one.job.slice(0, 1000),
    assistants: one.assistants.slice(0, 16).map((held) => held.slice(0, 200)),
  })),
  drop: given.drop.slice(0, 16).map((id) => id.slice(0, 80)),
  say: given.say.slice(0, 2000),
});

const PAUSE =
  /\b(?:be right back|brb|right back|back in (?:a|one|two|five|ten|\d+) ?(?:min(?:ute)?s?|moments?|sec(?:ond)?s?|bit|few)?|(?:one|just a|give me a|hang on a|wait a|hold on a) (?:min(?:ute)?|moment|sec(?:ond)?)|hang on|hold on)\b/;
/** They step away: nothing is asked until they write again. */
export const stepsAway = (text: string): boolean =>
  !sentences(text).some(asksSomething) && wordsIn(text) <= 12 && PAUSE.test(plain(text));

const JUST_DO_IT =
  /\b(?:just (?:set (?:it|this|everything) up|do it|make it|go ahead|create it|pick (?:something|for me))|(?:you (?:choose|decide|pick)|surprise me|use (?:the )?defaults?|sensible defaults?|whatever you think))\b/;
export const wantsItDone = (text: string): boolean => JUST_DO_IT.test(plain(text));
/** Nothing else is said with it, so no model is needed to understand it. */
export const onlyWantsItDone = (text: string): boolean => wantsItDone(text) && wordsIn(text) <= 7;

const DID =
  'created|saved|set up|switched|turned|connected|activated|installed|bought|booked|enabled|published|launched|finished|registered|called|deployed';
const CLAIMS = [
  new RegExp(`\\b(?:i|we)(?:['’]ve| have|['’]m| am)? (?:(?:just|now|already|also) )*(?:${DID})\\b`, 'i'),
  new RegExp(
    `\\b(?:is|are|['’]s|['’]re|was|were|been|gets?) (?:(?:now|all|already|fully|successfully) )*(?:${DID}|live|online|running|up and running|active|on)\\b(?! (?:the|your|this) (?:draft|page))`,
    'i',
  ),
  /\b(?:setup|step|everything|it) is (?:all )?(?:done|complete|finished)\b|\ball (?:done|set)\b/i,
];
const NOT_YET =
  /\b(?:not|nothing|never|no|until|once|when|after|before|if|will|can|later|would|should)\b|n['’]t\b|['’]ll\b/i;
/** A sentence that says something was done which no operation did. */
export const claimsDone = (sentence: string): boolean =>
  CLAIMS.some((claim) => claim.test(sentence)) && !NOT_YET.test(sentence);
const NOTED_CLAIMS = [
  /\b(?:i|we)(?:['’]ve| have|['’]ll| will)? (?:(?:just|now|already|also|all) )*(?:added|noted|updated|changed|removed|put|wrote|written|captured|recorded|saved|stored|kept|included|filled|got (?:it|that|this|all|everything))\b/i,
  /\b(?:is|are|['’]s|['’]re|was|were|been|has been|have been) (?:(?:now|all|already|also|fully) )*(?:captured|noted|recorded|covered|included|in (?:the|your) (?:draft|plan))\b/i,
  /\b(?:draft|plan) (?:(?:now|already|also) )*(?:has|holds|covers|includes|shows|reflects|contains)\b/i,
  /^(?:noted|got it|captured|done|added)\b/i,
];
/**
 * "I wrote that down" (PANT-3516): code says what changed, in its own line, so the model's own word for it is never
 * kept, true or not.
 */
export const claimsNoted = (sentence: string): boolean => NOTED_CLAIMS.some((claim) => claim.test(sentence));
/** A message this long gets the parts it changed named, even when the model reacted in its own words. */
const LONG_WORDS = 25;
/** A message this long that changed nothing is told so. */
const SAYS_SOMETHING_WORDS = 8;
const ASKS_SECRET = /\b(?:pass ?(?:word|code|phrase)|pin|api key|key|card number|security code|phone number)s?\b/i;

const partyText = (turn: Turn): string => turn.parts.map((part) => (part.type === 'text' ? part.text : '')).join(' ');

export interface SetupTurnDeps {
  /** What was typed, with secrets already taken out. */
  text: string;
  /** Something was taken out of it. */
  removed: boolean;
  /** The chat before this turn. */
  history: readonly HistoryMessage[];
  /** The parts Create already made or asked for: the chat no longer changes them. */
  frozen: ReadonlySet<string>;
  /** The draft as stored now. */
  read(): Promise<SetupDraft>;
}

export interface SetupTurn {
  run: IntakeRun;
  /** What the turn came to; undefined when the engine refused it before the model. */
  result(): { commit?: (draft: SetupDraft) => void; pause: boolean; failed?: LlmErrorKind } | undefined;
}

/** Applies the model's changes; one that does not fit, or is about something `frozen`, is left out. */
function applyChanges(draft: SetupDraft, given: SetupDecision, frozen: ReadonlySet<string>): void {
  const made = new Map<string, string>();
  const known = (id: string): string => made.get(id.trim().toLowerCase()) ?? id.trim();
  for (const id of given.drop) if (!frozen.has(known(id))) remove(draft, known(id));
  const order = { company: 0, assistant: 1, role: 2 } as const;
  for (const one of [...given.changes].sort((a, b) => order[a.what] - order[b.what])) {
    const source = one.sure ? 'said' : 'assumed';
    const key = one.id.trim().toLowerCase();
    const id = made.get(key) ?? (/^[ar]\d+$/.test(key) ? key : undefined);
    if (id !== undefined && frozen.has(id)) continue;
    const text = (value: string) => (value.trim() === '' ? undefined : value);
    try {
      let wanted: DraftChange;
      if (one.what === 'company') {
        if (text(one.name) === undefined) continue;
        wanted = { what: 'company', name: one.name };
      } else if (one.what === 'assistant') {
        const [name, manner, character] = [text(one.name), text(one.manner), text(one.character)];
        if (name === undefined && manner === undefined && character === undefined) continue;
        wanted = {
          what: 'assistant',
          ...(id === undefined ? {} : { id }),
          ...(name === undefined ? {} : { name }),
          ...(manner === undefined ? {} : { manner }),
          ...(character === undefined ? {} : { character }),
        };
      } else {
        const job = text(one.job);
        const holders = one.assistants
          .map(known)
          .filter((held) =>
            draft.assistants.some((a) => a.id === held || a.name?.value.toLowerCase() === held.toLowerCase()),
          );
        if (one.kind === 'unknown' && job === undefined && holders.length === 0) continue;
        // The same kind of role with no other job is the one already there, not a second one; a job for a kind of
        // role fills the one of that kind whose job is still empty (PANT-3516).
        const twin =
          id ??
          (one.kind === 'unknown'
            ? undefined
            : draft.roles.find((r) => r.kind?.value === one.kind && !frozen.has(r.id) && (!job || r.job === undefined))
                ?.id);
        wanted = {
          what: 'role',
          ...(twin === undefined ? {} : { id: twin }),
          ...(one.kind === 'unknown' ? {} : { kind: one.kind }),
          ...(job === undefined ? {} : { job }),
          ...(holders.length === 0 ? {} : { assistants: holders }),
        };
      }
      const on = change(draft, wanted, source);
      if (key !== '') made.set(key, on);
    } catch (error) {
      if (!(error instanceof DraftError)) throw error;
    }
  }
  settle(draft);
}

/** A question asked before and still open is not asked for ever: it gets its default, marked as a guess. */
function settleAsked(draft: SetupDraft): void {
  const times = (key: string) => draft.asked.filter((asked) => asked === key).length;
  if (draft.assistants.length === 0 && times('name') > 1) {
    change(draft, { what: 'assistant', name: DEFAULT_NAME }, 'assumed');
  }
  for (const one of draft.assistants) {
    if (one.manner === undefined && times(`manner:${one.id}`) > 0) {
      one.manner = { value: DEFAULT_MANNER, source: 'assumed' };
    }
  }
  for (const role of draft.roles) {
    const first = draft.assistants[0];
    if (role.assistants.length === 0 && first !== undefined && times(`role_assistant:${role.id}`) > 1) {
      role.assistants = [first.id];
    }
    if (role.kind === undefined && times('roles') > 1) role.kind = { value: DEFAULT_KIND, source: 'assumed' };
  }
}

/** Counts a question as asked. */
export function ask(draft: SetupDraft, gap: Gap): string {
  draft.asked.push(gapKey(gap));
  return questionFor(draft, gap);
}

/** What is said, and what the draft becomes. Pure but for `draft`, which it changes. */
export function decide(
  draft: SetupDraft,
  given: SetupDecision,
  turn: Pick<SetupTurnDeps, 'text' | 'removed' | 'history' | 'frozen'>,
): string {
  const before = snapshot(draft);
  applyChanges(draft, given, turn.frozen);
  // What the model left out, code still hears: the jobs of the roles it fits, and what is for later (PANT-3516).
  const heard = hear(turn.text);
  const filled = fillJobs(draft, heard, turn.frozen);
  const later = noteLater(draft, heard);
  settle(draft);
  const parts = changedParts(before, draft);
  const changed = parts.length > 0 || later.length > 0;
  settleAsked(draft);
  const said = sentences(withoutSecrets(given.say.replace(/\s+/g, ' ').trim()).text);
  const own = said.filter((one) => !takesLeave(one) && !claimsDone(one) && !claimsNoted(one));
  const told = own.filter((one) => !asksSomething(one));
  const long = wordsIn(turn.text);
  const named =
    parts.length > 0 &&
    (filled.length > 0 || long >= LONG_WORDS || told.length === 0 || said.some((one) => claimsNoted(one)));
  const start = [
    ...(turn.removed ? [SETUP_SECRET_LINE] : []),
    ...(named ? [changedLine(parts)] : []),
    ...(later.length > 0 ? [laterLine(later)] : []),
  ];
  const fit = (parts: readonly string[], last: string): string => {
    const kept = [...parts];
    while (kept.length > 0 && [...kept, last].join(' ').length > SAY_MAX) kept.pop();
    return [...kept, last].filter(Boolean).join(' ').slice(0, SAY_MAX);
  };

  if (given.just_do_it || wantsItDone(turn.text)) {
    fillDefaults(draft);
    return fit(start, GUESSED_LINE);
  }
  // Their question is answered and nothing is asked on top of it.
  const theyAsked = given.answers || sentences(turn.text).some(asksSomething);
  if (theyAsked && !changed) return fit([...start, ...told.slice(0, 5)], told.length === 0 ? NO_ANSWER_LINE : '');
  if (!changed && long >= SAYS_SOMETHING_WORDS) start.push(NOTHING_CHANGED_LINE);

  const reaction = [...start, ...told.slice(0, theyAsked ? 4 : 2)];
  const gap = gapsOf(draft)[0];
  if (gap === undefined) {
    const last = turn.history.findLast((line) => line.role === 'assistant')?.text ?? '';
    return fit(reaction, last.endsWith(READY_LINE) || last.endsWith(READY_AGAIN) ? READY_AGAIN : READY_LINE);
  }
  const scripted = ask(draft, gap);
  const question = own.findLast(asksSomething);
  const usable =
    question !== undefined && given.asks === gap.what && wordsIn(question) <= 40 && !ASKS_SECRET.test(question);
  return fit(reaction.length === 0 ? [NOTED] : reaction, usable ? question : scripted);
}

const notice = (draft: SetupDraft): string => {
  const open = gapsOf(draft);
  return [
    `Facts about this setup:\n${SETUP_FACTS}`,
    open.length === 0
      ? 'Nothing is open. React in a few words, set asks to none and ask nothing.'
      : `Open questions, in order:\n${open.map((gap) => `- ${gap.what}: ${questionFor(draft, gap)}`).join('\n')}`,
  ].join('\n\n');
};

const held = (draft: SetupDraft): string => {
  const said = (value?: { value: string; source: string }) =>
    value === undefined ? undefined : value.source === 'assumed' ? `${value.value} (a guess)` : value.value;
  return `The draft so far: ${JSON.stringify({
    company: said(draft.company),
    assistants: draft.assistants.map((one) => ({
      id: one.id,
      name: said(one.name),
      manner: said(one.manner),
      character: said(one.character),
    })),
    roles: draft.roles.map((one) => ({
      id: one.id,
      kind: said(one.kind),
      job: said(one.job),
      assistants: one.assistants,
    })),
  })}`;
};

/** One typed turn, as the interview host runs it. */
export function createSetupTurn(deps: SetupTurnDeps): SetupTurn {
  let result: ReturnType<SetupTurn['result']>;

  const model = (llm: LlmAdapter): LlmAdapter => ({
    id: llm.id,
    ...(llm.model === undefined ? {} : { model: llm.model }),
    async generate<T>(request: LlmRequest<T>): Promise<LlmResponse<T>> {
      const usage = { inputTokens: 0, outputTokens: 0 };
      const as = (say: string): LlmResponse<T> => ({
        value: { facts: {}, action: null, say } satisfies TurnDecision as T,
        usage,
        finishReason: 'stop',
        model: llm.model ?? llm.id,
      });
      if (onlyWantsItDone(deps.text)) {
        result = { commit: fillDefaults, pause: false };
        return as(GUESSED_LINE);
      }
      const before = await deps.read();
      const context: ContentPart[] = [
        memoryPart(held(before)),
        systemNotice(notice(before)),
        ...request.input.context.filter((part) => part.type === 'text' && part.origin === 'party'),
      ];
      let kind: LlmErrorKind = 'unavailable';
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          const answer = await llm.generate({
            ...request,
            input: buildModelInput(request.input.rules, context),
            history: deps.history.slice(-HISTORY_LINES),
            schema: SetupDecisionSchema,
            timeoutMs: MODEL_TIMEOUT_MS,
          });
          usage.inputTokens += answer.usage.inputTokens;
          usage.outputTokens += answer.usage.outputTokens;
          const parsed = SetupDecisionSchema.safeParse(answer.value);
          if (!parsed.success) throw new LlmError('invalid_output', true, 'the setup answer had the wrong form');
          const answered = within(parsed.data);
          // Decided on the draft as it is now, and again as it is stored: it may be edited by hand meanwhile.
          const say = decide(await deps.read(), answered, deps);
          const pause = answered.pause && answered.changes.length === 0;
          result = { commit: (draft) => void decide(draft, answered, deps), pause };
          return as(say);
        } catch (error) {
          if (request.signal.aborted) throw error;
          kind = error instanceof LlmError ? error.kind : 'unavailable';
          if (!(error instanceof LlmError) || !error.retryable) break;
        }
      }
      result = { pause: false, failed: kind };
      return as(deps.removed ? `${SETUP_SECRET_LINE} ${FAILED_LINES[kind]}` : FAILED_LINES[kind]);
    },
  });

  return {
    result: () => result,
    run: {
      rules: setupRules(),
      lines: SETUP_LINES,
      limits: SETUP_LIMITS,
      session: {
        // The words were cleaned before they came here.
        mask: (turn) => (partyText(turn) === deps.text ? undefined : deps.text),
        opening: () => '',
        model,
        handler: (inner) => inner,
      },
    },
  };
}
