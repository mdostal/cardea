// A partner is asked which way the work goes (PANT-3530, `house_rules.partner_direction`). Referral terms run in
// two directions (PANT-3315): the other party brings work to us and we pay them, or we send work to them and they
// pay us. The two are never mixed, and that is held in code around the turn model, not only in the rules:
// - the model says in the same turn which way this party's work goes (`brings_work`, `wants_work` or `unknown`);
//   the first direction it names holds for the rest of the conversation;
// - while the direction is unknown, a reply that names a referral figure is replaced with the question;
// - once it is known, a reply that names a figure of the other direction only is replaced with this direction's
//   terms, as the operator set them.
// The routing field is stripped before the engine validates the answer.
import { type EarlyCall, type LlmAdapter, type LlmRequest, numbersInText, startsEarly } from '@cardea/conversation';
import { z } from 'zod';
import type { FrontDesk, PercentRange } from '../contracts/index.js';
import { PARTNER_DIRECTION_LINE, referralTermsText } from './rules-text.js';

export { PARTNER_DIRECTION_LINE };

export const PARTNER_DIRECTIONS = ['brings_work', 'wants_work'] as const;
export type PartnerDirection = (typeof PARTNER_DIRECTIONS)[number];

/** Said in place of a referral figure while nobody knows which way the work goes. */
export const PARTNER_DIRECTION_QUESTION =
  'Before I go into terms: would you like to bring work to us, or are you looking for work from us?';

/** One conversation's partner state. */
export interface PartnerTurnState {
  direction?: PartnerDirection;
}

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
): string | undefined {
  const wePay = figures(referral.wePay);
  const theyPay = figures(referral.theyPay);
  if (!PERCENT.test(reply.normalize('NFKC'))) return undefined;
  const said = numbersInText(reply);
  if (direction === undefined)
    return said.some((n) => wePay.has(n) || theyPay.has(n)) ? PARTNER_DIRECTION_QUESTION : undefined;
  const [own, other] = direction === 'brings_work' ? [wePay, theyPay] : [theyPay, wePay];
  if (!said.some((n) => other.has(n) && !own.has(n))) return undefined;
  const [, wePayLine, theyPayLine] = referralTermsText(referral);
  const line = (direction === 'brings_work' ? wePayLine : theyPayLine) as string;
  return line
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
    ...early,
    async generate<T>(request: LlmRequest<T>) {
      const directed = withDirection(request);
      if (directed === undefined) return model.generate(request);
      const response = await model.generate(directed);
      const { partner_direction, ...answer } = response.value as Record<string, unknown>;
      if (state.direction === undefined && (partner_direction === 'brings_work' || partner_direction === 'wants_work'))
        state.direction = partner_direction;
      if (typeof answer.say === 'string') {
        const instead = partnerReply(answer.say, referral, state.direction);
        if (instead !== undefined) answer.say = instead;
      }
      return { ...response, value: answer as T };
    },
  };
}
