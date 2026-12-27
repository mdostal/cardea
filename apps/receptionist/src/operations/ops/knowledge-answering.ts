// What a receptionist needs before callers hear a shared fact from it, and the changes one approval makes for that
// (PANT-3520): the knowledge level `public`, a type that can answer, and answering switched on. A receptionist made
// before setup did this lacks some of it, and an approval that left one out would share facts nobody ever hears.
// Every change is named in the approval before a person decides.

import { accountRulesOf } from '../../answers/account-rules.js';
import { ANSWER_SOURCES, DEFAULT_ANSWER_RULES } from '../../answers/rules.js';
import { PERSONA_CAPS } from '../../settings/persona.js';
import { receptionistSettings } from '../../settings/service.js';
import type { Slug } from '../../store/slug.js';
import { behaviourOf } from '../../types/behaviour.js';
import { OperationError } from '../registry.js';
import type { ApprovalCheck, ChangeBy, OperationContext } from '../types.js';

const PUBLIC = 'public';
/** The type that answers from public facts and is otherwise as careful as the one it takes the place of. */
const ANSWERING_TYPE = 'full';

export interface FactReader {
  slug: Slug;
  /** It is granted the public facts of every receptionist of this install, not only its own. */
  reads: boolean;
  /** Its type can answer questions at all. */
  canAnswer: boolean;
  answering: boolean;
  /**
   * The three switches answering needs (PANT-3557): whether answer rules that name a kind are written, the level and
   * `may_respond`. Undefined when they cannot be read.
   */
  switches?: { rules: boolean; level: string; mayRespond: boolean };
  /** Why it cannot use the facts, in fixed words; undefined when it can. */
  whyNot?: string;
  /** The levels it is granted; undefined while it reads its own public facts only. */
  levels: readonly string[] | undefined;
  playbook: string;
}

/** How `slug` stands towards shared facts; undefined when its settings cannot be read. */
export async function factReader({ home, services }: ApprovalCheck, slug: Slug): Promise<FactReader | undefined> {
  const read = await receptionistSettings(home, slug);
  if (!read.ok) return undefined;
  const { document } = read.settings;
  const levels = document.knowledge?.levels;
  const rules = await services.showAnswerRules(home, slug);
  const whyNot =
    document.type === 'cautious-screener'
      ? 'It only screens suspected scams and answers nobody.'
      : levels === undefined && (accountRulesOf(document.response_rules)?.keys.length ?? 0) > 0
        ? // A list of levels would end its account answers, so a person chooses that list with care.
          `It answers from account records. Name its knowledge levels first: cardea settings set ${slug} knowledge.levels public,role`
        : undefined;
  return {
    slug,
    reads: levels?.includes(PUBLIC) === true,
    canAnswer: behaviourOf(document.type).knowledge !== 'none',
    answering: rules.ok && rules.answering,
    ...(rules.ok
      ? {
          switches: {
            rules: rules.answers !== null && rules.answers.sources.length > 0,
            level: String(rules.level),
            mayRespond: rules.may_respond === true,
          },
        }
      : {}),
    ...(whyNot === undefined ? {} : { whyNot }),
    levels,
    playbook: document.persona?.playbook ?? '',
  };
}

/** What switching on answering changes, for the person who is asked about it. */
export const answeringText = (slug: string): string =>
  `Switch on answering for ${slug}: it answers questions from what callers may hear, on calls, in meetings and in its connected channels. One that only takes messages today becomes one that can answer.`;

/** What an approval changes about one receptionist, one line each; nothing it has already is named. `name` is what the operator calls it. */
export function readerChanges(reader: FactReader, answering: boolean, name: string = reader.slug): string[] {
  return [
    ...(reader.reads ? [] : [`${name} may use the public facts of this organisation.`]),
    ...(answering && !reader.canAnswer
      ? [`${name} changes from only taking messages to one that can answer questions.`]
      : []),
    ...(answering && !reader.answering
      ? [
          `Answering is switched on for ${name}: it answers questions from public facts, on calls, in meetings and in its connected channels.`,
          ...switchChanges(reader, name),
        ]
      : []),
  ];
}

const SOURCE_NAMES: Readonly<Record<string, string>> = { faq: 'FAQs', offer: 'offers', info: 'info' };
const inWords = (items: readonly string[]): string =>
  items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;

/**
 * Each switch that switching on answering changes, one line each (PANT-3557): a receptionist made by an older version
 * may have public facts with no answer rules, the level basic and `may_respond` off, and the approval names all three.
 */
function switchChanges({ switches }: FactReader, name: string): string[] {
  if (switches === undefined) return [];
  const sources = inWords(DEFAULT_ANSWER_RULES.sources.map((source) => SOURCE_NAMES[source] ?? source));
  return [
    ...(switches.rules ? [] : [`Answer rules for ${name}: it answers from public ${sources}.`]),
    ...(switches.level === 'responding' ? [] : [`Level for ${name}: ${switches.level} to responding.`]),
    ...(switches.mayRespond ? [] : [`May respond for ${name}: off to on.`]),
  ];
}

const personAt = (ctx: OperationContext): ChangeBy => ({
  actor: ctx.actor,
  via: ctx.via,
  ...(ctx.confirmedVia ? { confirmedVia: ctx.confirmedVia } : {}),
  ...(ctx.client ? { client: ctx.client } : {}),
  ...(ctx.tokenId ? { tokenId: ctx.tokenId } : {}),
  typedConfirmation: true,
});

const applied = (result: { ok: true } | { ok: false; reason: string }): void => {
  if (!result.ok) throw new OperationError(result.reason);
};

const set = async (ctx: OperationContext, slug: Slug, key: string, value: string): Promise<void> =>
  applied(await ctx.services.setSetting(ctx.home, { slug, key, value }, personAt(ctx)));

/** Grants the level `public`, next to what is granted already. */
export async function grantPublicFacts(ctx: OperationContext, reader: FactReader): Promise<void> {
  if (!reader.reads) await set(ctx, reader.slug, 'knowledge.levels', [...(reader.levels ?? []), PUBLIC].join(','));
}

/** Refuses, before anything changes, a receptionist that cannot be made to answer. */
export async function checkAnswering(ctx: OperationContext, slug: Slug): Promise<void> {
  const reader = await factReader(ctx, slug);
  if (reader === undefined) throw new OperationError(`The settings of ${slug} cannot be read.`);
  if (reader.whyNot !== undefined) throw new OperationError(reader.whyNot);
}

/** Turns answering on, whatever it lacks for it; each setting refuses without a person at the prompt. */
export async function switchOnAnswering(ctx: OperationContext, slug: Slug): Promise<boolean> {
  const reader = await factReader(ctx, slug);
  if (reader?.canAnswer === false) await set(ctx, slug, 'type', ANSWERING_TYPE);
  const rules = await ctx.services.showAnswerRules(ctx.home, slug);
  // Answering that setup left off has a list of no kinds, which would stay empty.
  const none = rules.ok && rules.answers !== null && rules.answers.sources.length === 0;
  const change = none ? { sources: [...ANSWER_SOURCES] } : {};
  applied(await ctx.services.setAnswerRules(ctx.home, { slug, change }, personAt(ctx)));
  await set(ctx, slug, 'level', 'responding');
  await set(ctx, slug, 'response_rules.may_respond', 'true');
  return isOn(ctx, slug);
}

export async function isOn(ctx: ApprovalCheck, slug: Slug): Promise<boolean> {
  const rules = await ctx.services.showAnswerRules?.(ctx.home, slug);
  return rules?.ok === true && rules.answering;
}

export interface Guide {
  use: 'never_say' | 'put_through';
  body: string;
  /** The words it was shared with before. */
  before: string | null;
}

const sentence = (use: Guide['use'], body: string): string =>
  `${use === 'never_say' ? 'Never talk about' : 'Put these through to a person'}: ${body.replace(/[.\s]+$/, '')}.`;

/** The playbook with these rules in it, each once; undefined when they do not fit. */
export function playbookWith(playbook: string, guides: readonly Guide[]): string | undefined {
  let text = playbook;
  for (const { use, body, before } of guides) {
    const line = sentence(use, body);
    const old = before === null ? undefined : sentence(use, before);
    if (text.includes(line)) continue;
    text = old !== undefined && text.includes(old) ? text.replace(old, () => line) : `${text} ${line}`.trim();
  }
  return text.length > PERSONA_CAPS.playbook ? undefined : text;
}

export async function writePlaybook(ctx: OperationContext, reader: FactReader, playbook: string): Promise<void> {
  if (playbook !== reader.playbook) await set(ctx, reader.slug, 'persona.playbook', playbook);
}
