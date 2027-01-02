// The operator's own rules for calls (PANT-3530, "Your rules"): who always gets through and who never does,
// what is urgent and at what hours, whether a seller is asked for a one-page summary, whether a partner is asked
// which way the work goes, whether prices come only from the knowledge, and how things reach the operator.
// Sensible rules are on from the start: nothing is stored until the operator changes one, and `houseRulesOf`
// fills in every default. Pure: it reads and writes nothing.
import { z } from 'zod';
import { callerKey, DELIVERY_MODES, type HouseRulesSettings, URGENT_HOURS } from '../screening/house-rules-core.js';

// The shape of the rules and the matching helpers live in screening/ so the call path reaches them without
// importing settings/ (test/boundary/no-operations-from-model.test.ts).
export {
  callerKey,
  DELIVERY_MODES,
  type DeliveryMode,
  type HouseRulesSettings,
  URGENT_HOURS,
  withinHours,
} from '../screening/house-rules-core.js';

export const HOUSE_RULES_LIST_MAX = 50;
export const URGENT_SIGNS_MAX = 20;
export const URGENT_SIGN_MAX_CHARS = 120;

export const DELIVERY_SCORE = { min: 0, max: 100, default: 70 } as const;

export const URGENT_HOURS_DEFAULT = '08:00-20:00';

/** Real questions before a put-through or a booking (PANT-4292): two for a new project, none for anything else. */
export const QUESTIONS_FIRST = {
  min: 0,
  max: 5,
  defaults: { project: 2, job: 0, partner: 0, other: 0 },
} as const;

const questionsFirst = (kind: keyof typeof QUESTIONS_FIRST.defaults) => {
  const error = `house_rules.questions_first_${kind} must be a whole number from ${QUESTIONS_FIRST.min} to ${QUESTIONS_FIRST.max}`;
  return z.number({ error }).int(error).min(QUESTIONS_FIRST.min, error).max(QUESTIONS_FIRST.max, error).optional();
};

const flag = (name: string) => z.boolean({ error: () => `house_rules.${name} must be true or false` });
const callerList = (name: string) =>
  z
    .array(
      z.string().refine((value) => callerKey(value) === value, {
        error: () => `house_rules.${name} entries must be a phone number like +13035550100 or an email address`,
      }),
    )
    .max(HOUSE_RULES_LIST_MAX, `house_rules.${name} holds at most ${HOUSE_RULES_LIST_MAX} entries`);

export const houseRulesBlock = z.strictObject({
  prices_from_knowledge: flag('prices_from_knowledge').optional(),
  ask_one_pager: flag('ask_one_pager').optional(),
  one_pager_auto_send: flag('one_pager_auto_send').optional(),
  partner_direction: flag('partner_direction').optional(),
  always_through: callerList('always_through').optional(),
  never_through: callerList('never_through').optional(),
  urgent_signs: z
    .array(
      z
        .string()
        .min(1)
        .max(URGENT_SIGN_MAX_CHARS)
        .regex(/^[^\p{Cc}]+$/u, `house_rules.urgent_signs entries must be 1 to ${URGENT_SIGN_MAX_CHARS} characters`),
    )
    .max(URGENT_SIGNS_MAX, `house_rules.urgent_signs holds at most ${URGENT_SIGNS_MAX} entries`)
    .optional(),
  urgent_hours: z.string().regex(URGENT_HOURS, 'house_rules.urgent_hours must look like 08:00-20:00').optional(),
  questions_first_project: questionsFirst('project'),
  questions_first_job: questionsFirst('job'),
  questions_first_partner: questionsFirst('partner'),
  questions_first_other: questionsFirst('other'),
  delivery: z
    .enum(DELIVERY_MODES, { error: () => `house_rules.delivery must be ${DELIVERY_MODES.join(', ')}` })
    .optional(),
  delivery_score: z
    .number()
    .int()
    .min(DELIVERY_SCORE.min)
    .max(DELIVERY_SCORE.max, `house_rules.delivery_score must be a whole number from 0 to 100`)
    .optional(),
});

export type StoredHouseRules = z.infer<typeof houseRulesBlock>;

/** What callers who sound urgent usually say, until the operator writes their own. */
export const URGENT_SIGNS_DEFAULT: readonly string[] = Object.freeze([
  'It is urgent or an emergency',
  'Something is down or broken right now',
  'A deadline is today',
]);

/** The rules with every default filled in. */
/** The rules of a document, each stored value or its default. */
export function houseRulesOf(document: { house_rules?: StoredHouseRules }): HouseRulesSettings {
  const stored = document.house_rules ?? {};
  return {
    prices_from_knowledge: stored.prices_from_knowledge ?? true,
    ask_one_pager: stored.ask_one_pager ?? true,
    one_pager_auto_send: stored.one_pager_auto_send ?? false,
    partner_direction: stored.partner_direction ?? true,
    always_through: stored.always_through ?? [],
    never_through: stored.never_through ?? [],
    urgent_signs: stored.urgent_signs ?? URGENT_SIGNS_DEFAULT,
    urgent_hours: stored.urgent_hours ?? URGENT_HOURS_DEFAULT,
    questions_first_project: stored.questions_first_project ?? QUESTIONS_FIRST.defaults.project,
    questions_first_job: stored.questions_first_job ?? QUESTIONS_FIRST.defaults.job,
    questions_first_partner: stored.questions_first_partner ?? QUESTIONS_FIRST.defaults.partner,
    questions_first_other: stored.questions_first_other ?? QUESTIONS_FIRST.defaults.other,
    delivery: stored.delivery ?? 'now',
    delivery_score: stored.delivery_score ?? DELIVERY_SCORE.default,
  };
}
