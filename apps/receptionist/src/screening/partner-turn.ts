// A partner is asked which way the work goes (PANT-3530, `house_rules.partner_direction`). Referral terms run in
// two directions (PANT-3315): the other party brings work to us and we pay them, or we send work to them and they
// pay us. The two are never mixed, and that is held in code around the turn model, not only in the rules:
// - the model says in the same turn which way this party's work goes (`brings_work`, `wants_work` or `unknown`);
//   the first direction it names holds for the rest of the conversation;
// - while the direction is unknown, a reply that names a referral figure is replaced with the question, once;
// - once it is known, a reply that names a figure of the other direction only is replaced with this direction's
//   terms, as the operator set them.
// The routing field is stripped before the engine validates the answer.
import {
  type EarlyCall,
  type LlmAdapter,
  type LlmRequest,
  numbersInText,
  sentencesIn,
  spelledToDigits,
  startsEarly,
} from '@cardea/conversation';
import { z } from 'zod';
import type { FrontDesk, PercentRange } from '../contracts/index.js';
import { withoutTheirFigures } from './pitch.js';
import { PARTNER_DIRECTION_LINE, referralTermsText } from './rules-text.js';
import { saidIn } from './said.js';

export { PARTNER_DIRECTION_LINE };

export const PARTNER_DIRECTIONS = ['brings_work', 'wants_work'] as const;
export type PartnerDirection = (typeof PARTNER_DIRECTIONS)[number];

/** Said in place of a referral figure while nobody knows which way the work goes. */
export const PARTNER_DIRECTION_QUESTION =
  'Before I go into terms: would you like to bring work to us, or are you looking for work from us?';

/** Said in place of a referral figure when they were asked which way the work goes and it is still not known. */
export const PARTNER_TERMS_LATER_LINE = 'The terms depend on which way the work goes, so I leave those to the team.';

/** One conversation's partner state. */
export interface PartnerTurnState {
  direction?: PartnerDirection;
  /** The history length of the turn they were asked which way the work goes; they are asked once. */
  askedAt?: number;
}

/** Asks both ways, in the model's own words: "would you bring work to us, or are you looking for work from us?" */
const ASKS_DIRECTION =
  /\b(?:bring|send|refer)\b[^.!?]*\b(?:work|clients?|customers?|referrals?|business)\b[^.!?]*\bor\b[^.!?]*\?/i;
export const asksDirection = (reply: string): boolean => ASKS_DIRECTION.test(reply);

/** The referral terms of one direction, as the operator set them. */
export function directionTerms(referral: NonNullable<FrontDesk['referral']>, direction: PartnerDirection): string {
  const [, wePayLine, theyPayLine] = referralTermsText(referral);
  return (direction === 'brings_work' ? wePayLine : theyPayLine) as string;
}

/** A sentence about who pays whom: it is a term, also when the figure in it is the caller's own. */
const PAYS = /\b(?:pays?|paid|gets?|receives?|earns?|keeps?|gives?)\b/i;

const DIRECTION_FIELD = z
  .enum([...PARTNER_DIRECTIONS, 'unknown'])
  .describe(
    'Referral partners only: does the other party want to bring work to us (brings_work), want work from us (wants_work), or is it not known yet (unknown)?',
  );

const figures = (range: PercentRange | undefined): Set<string> => {
  const out = new Set<string>();
  if (range === undefined) return out;
  for (let n = range.min; n <= range.max; n += 1) {
    out.add(String(n));
    out.add(`${n}%`);
  }
  return out;
};

/** Referral terms are percentages: a reply with none ("call back at 10") names no referral figure. */
const PERCENT = /\d\s?(?:%|percent\b|per cent\b)/i;

/**
 * What to say instead of `reply`, or undefined when it may be said. Pure, so it is tested on its own: in a reply
 * that says a percentage, a figure is any number that falls in one direction's range.
 */
export function partnerReply(
  reply: string,
  referral: NonNullable<FrontDesk['referral']>,
  direction: PartnerDirection | undefined,
  /** What they said so far: their own figure may be said back, outside a sentence about who pays whom. */
  theySaid = '',
): string | undefined {
  const wePay = figures(referral.wePay);
  const theyPay = figures(referral.theyPay);
  const text = sentencesIn(spelledToDigits(reply.normalize('NFKC')))
    .filter((sentence) => PAYS.test(sentence) || withoutTheirFigures(sentence, theySaid) !== '')
    .join(' ');
  if (!PERCENT.test(text)) return undefined;
  const said = numbersInText(text);
  if (direction === undefined)
    return said.some((n) => wePay.has(n) || theyPay.has(n)) ? PARTNER_DIRECTION_QUESTION : undefined;
  const [own, other] = direction === 'brings_work' ? [wePay, theyPay] : [theyPay, wePay];
  if (!said.some((n) => other.has(n) && !own.has(n))) return undefined;
  return directionTerms(referral, direction)
    .replace(/^- /, '')
    .replace(/; say the operator will discuss them\.$/, '. The operator will discuss them.');
}

/** Wraps the turn model with the partner-direction rule; answers that are not turn decisions pass through. */
export function partnerTurn(
  model: LlmAdapter,
  referral: NonNullable<FrontDesk['referral']>,
  state: PartnerTurnState,
): LlmAdapter {
  const extended = new WeakMap<object, z.ZodType>();
  const withDirection = <T>(request: LlmRequest<T>): LlmRequest<T> | undefined => {
    const schema = request.schema;
    if (!(schema instanceof z.ZodObject) || !schema.shape.say) return undefined;
    let directed = extended.get(schema);
    if (directed === undefined) {
      directed = schema.extend({ partner_direction: DIRECTION_FIELD });
      extended.set(schema, directed);
    }
    return { ...request, schema: directed as unknown as LlmRequest<T>['schema'] };
  };
  const early = startsEarly(model)
    ? {
        early<T>(request: LlmRequest<T>, call: EarlyCall) {
          model.early(withDirection(request) ?? request, call);
        },
      }
    : {};
  return {
    id: model.id,
    ...(model.streams === undefined ? {} : { streams: model.streams }),
    ...early,
    async generate<T>(request: LlmRequest<T>) {
      const directed = withDirection(request);
      if (directed === undefined) return model.generate(request);
      const response = await model.generate(directed);
      const { partner_direction, ...answer } = response.value as Record<string, unknown>;
      if (state.direction === undefined && (partner_direction === 'brings_work' || partner_direction === 'wants_work'))
        state.direction = partner_direction;
      if (typeof answer.say === 'string') {
        const turn = request.history.length;
        const instead = partnerReply(answer.say, referral, state.direction, saidIn(request));
        // Asked once, by the model or by this line; a rephrase inside the same turn may ask it again.
        const asked = state.askedAt !== undefined && state.askedAt !== turn;
        if (instead !== undefined)
          answer.say = instead === PARTNER_DIRECTION_QUESTION && asked ? PARTNER_TERMS_LATER_LINE : instead;
        if (state.askedAt === undefined && asksDirection(answer.say as string)) state.askedAt = turn;
      }
      return { ...response, value: answer as T };
    },
  };
}
