import type { Answers } from '@cardea/conversation';
import { z } from 'zod';
import { RECEPTIONIST_NAME_MAX_LENGTH, receptionistNames } from '../../assistants/names.js';
import {
  AssistantsError,
  type AssistantsState,
  readAssistantsIfAny,
  readReceptionistNames,
  type ReceptionistNameRow,
  writeReceptionistLabel,
} from '../../assistants/store.js';
import { withApprovalsStore } from '../../control/approvals/store.js';
import { untrusted } from '../../control/untrusted.js';
import type { HomePath } from '../../home/resolve.js';
import { extendUiSession } from '../../home/token.js';
import { SETUP_STOPPED } from '../../wizard/runner.js';
import { contextAsksAreEmpty } from '../../wizard/steps/context-asks.js';
import {
  normalizeRoleAnswers,
  roleApprovalSummary,
  rolesNeedPerson,
  roleWallCrossings,
  wallRefusal,
} from '../../wizard/steps/roles.js';
import { soundIsDefault } from '../../wizard/steps/sound.js';
import { ForbiddenOperationError, OperationError, RefusedOperationError, RejectedApprovalError } from '../registry.js';
import { mayReach, type Operation } from '../types.js';
import { blurbField, brandField, receptionistStateField, slugField } from './fields.js';
import { answerValue, notesOf, plainSetup, setupNotes, setupRequest } from './setup.js';

// The setup answers document: the identity answers and every other answer of the wizard's plan.
const addInput = z.object({ slug: slugField, brand: brandField, blurb: blurbField.default('') }).catchall(answerValue);

const addOutput = z.strictObject({ slug: z.string(), recovered: z.boolean(), ...setupNotes, next: z.string() });

const SUMMARY_WORDS = 160;

/** Text someone wrote, on one line, cut short and in quotes, so it cannot pass for Cardea's own words. */
function quoted(value: string): string {
  const line = value.replace(/[\p{C}\p{Zl}\p{Zp}\s]+/gu, ' ').trim();
  return JSON.stringify(line.length > SUMMARY_WORDS ? `${line.slice(0, SUMMARY_WORDS)}...` : line);
}

/**
 * What the person at the terminal approves: who is created, and every answer that made it wait for them.
 * Names and choices are quoted. The operator's own lines (what it may offer, the greeting, each context
 * line) are only named, never echoed: this summary goes back in the API and MCP answer, and those lines stay
 * out of it (PANT-2946). The person sees the words themselves on the review at the terminal.
 */
function addDetails(answers: Answers): string[] {
  const said = (key: string) => {
    const value = answers[key];
    return typeof value === 'string' && value.trim() !== '' ? quoted(value) : undefined;
  };
  const given = (key: string) => (said(key) === undefined ? undefined : 'given');
  const parts = [
    `Create the receptionist ${said('brand') ?? 'without a name'} (${String(answers.slug)})`,
    ...[
      ['model', said('adapters.llm')],
      ['sound', said('persona.sound')],
      ['what it may offer', given('persona.offers')],
      ['greeting', given('screening.greeting')],
      ['passes calls to', said('forward.number')],
      ...Object.keys(answers)
        .filter((key) => key.startsWith('context_asks.') && typeof answers[key] === 'string')
        .map((key) => [`${key.slice('context_asks.'.length).replaceAll('_', ' ')} line`, given(key)] as const),
    ].flatMap(([label, value]) => (value === undefined ? [] : [`${label} ${value}`])),
    ...(answers['recording.audio_default'] === true ? ['records call audio'] : []),
  ];
  return parts;
}

/** The roles and assistants in words, with the warning about the wall as things are stored now (D41). */
async function addSummary(answers: z.infer<typeof addInput>, home?: HomePath): Promise<string> {
  const given = plainSetup.answers(answers);
  const roles = normalizeRoleAnswers(given);
  const wall =
    home === undefined || !roles.ok
      ? undefined
      : wallRefusal(roleWallCrossings(roles.answers, await readAssistantsIfAny(home)));
  return `${roleApprovalSummary(given)}${wall === undefined ? '' : ` ${wall}`}`;
}

/**
 * Adds a receptionist with its own SQLite file to an initialised home, from the setup answers. A
 * caller limited to some of the install's receptionists cannot add one; a browser session that
 * reaches all of them can, and then reaches the new one too.
 */
export const receptionistAddOperation: Operation<typeof addInput, typeof addOutput> = {
  name: 'receptionist.add',
  description: 'Add a receptionist with its own database to the instance from the setup answers.',
  input: addInput,
  output: addOutput,
  surfaces: { cli: true, api: true, mcp: true },
  scopes: ['write'],
  mutates: true,
  // How it sounds is a persona change (PANT-3007, D41): over the API and MCP, an answer other than the default
  // waits for a person's approval at the terminal; the defaults store nothing and go straight through.
  // So are the context-first ask lines (PANT-2946): any context_asks line given waits for that approval too.
  // A role for the team only, or one that reads internal levels, waits too (PANT-3336, D41), as does a pairing that
  // puts an assistant on both sides of the wall; that one reads the stored pairings, and a failed read counts.
  // And so does an assistant's manner in someone's own words (PANT-3395); the ready-made ones are our own text.
  approvalRequiredWhen: async (answers, check) => {
    const given = plainSetup.answers(answers);
    if (!soundIsDefault(given) || !contextAsksAreEmpty(given)) return true;
    const roles = normalizeRoleAnswers(given);
    // Answers the plan refuses anyway: the setup says why, and nothing is created.
    if (!roles.ok) return false;
    return rolesNeedPerson(roles.answers, check === undefined ? undefined : await readAssistantsIfAny(check.home));
  },
  // The roles and assistants in words: what a person approves is on the approval itself (PANT-3395).
  approvalSummary: (answers, check) => addSummary(answers, check?.home),
  approvalRequiredWhenLabel:
    'persona.sound other than casual, persona.offers given, any context_asks line given, a role for the team only or reading internal levels, a pairing across the wall, or an assistant described in own words',
  precheck: async (check, answers) =>
    check.services.receptionistProblem?.(check.home, {
      answers: plainSetup.answers(answers),
      keysLater: true,
      by: { actor: 'operator', via: 'api' },
    }),
  approvalDetails: (answers) => addDetails(plainSetup.answers(answers)),
  setup: { ...plainSetup, wizard: 'add' },
  async handler(ctx, answers) {
    if (ctx.receptionists !== undefined) {
      const rows = await ctx.services.listReceptionists(ctx.home);
      if (rows.some((row) => !mayReach(ctx, row.slug))) throw new ForbiddenOperationError('receptionist.add');
    }
    if (ctx.approvalId !== undefined) {
      // What was approved is what is made: a role that reads or crosses more now than its approval said is refused.
      const id = ctx.approvalId;
      const words = await addSummary(answers, ctx.home);
      const approved = await withApprovalsStore(ctx.home, (store) => store.get(id));
      // A scenario or another approved operation that makes receptionists was approved under its own words.
      if (approved === undefined || (approved.operation === 'receptionist.add' && approved.summary !== words)) {
        throw new RejectedApprovalError(
          'stale',
          'The assistants and roles changed since this was asked for, so it was not applied. Ask for it again.',
        );
      }
    }
    const result = await ctx.services.createReceptionist(ctx.home, setupRequest(ctx, plainSetup.answers(answers)));
    if (!result.ok) {
      // Which question stopped the setup is said on every surface; what a failed apply says is not.
      if (result.reason.startsWith(SETUP_STOPPED)) throw new RefusedOperationError(result.reason);
      throw new OperationError(result.reason);
    }
    if (ctx.receptionists !== undefined && ctx.tokenId !== undefined) {
      for (const slug of new Set([result.slug, ...(result.made ?? []).map((one) => one.slug)])) {
        extendUiSession(ctx.home, ctx.tokenId, slug);
      }
    }
    return {
      slug: result.slug,
      recovered: result.recovered,
      ...notesOf(result),
      next: 'cardea receptionist list',
    };
  },
};

const listInput = z.strictObject({});

const listOutput = z.strictObject({
  receptionists: z.array(
    z.strictObject({
      slug: z.string(),
      brand: untrusted(z.string(), { source: 'operator' }),
      /** What every list shows for it, unique within the install (PANT-3519). */
      name: untrusted(z.string(), { source: 'operator' }),
      /** The operator's own name for it, or null while it goes by the default. */
      label: untrusted(z.string().nullable(), { source: 'operator' }),
      /** The role template it was set up for, or null when not known. */
      job: z.string().nullable(),
      state: receptionistStateField,
    }),
  ),
});

/**
 * Every receptionist's name, worked out over the whole install so no two read the same. A registry that
 * cannot be read leaves every one on its short name rather than taking the list away.
 */
async function namesOf(home: HomePath, rows: readonly { slug: string; brand: string }[]) {
  const empty: [ReceptionistNameRow[], AssistantsState] = [[], { assistants: [], pairings: [] }];
  const [stored, assistants] = await Promise.all([readReceptionistNames(home), readAssistantsIfAny(home)]).catch(
    () => empty,
  );
  const named = new Map(stored.map((row) => [row.slug, row]));
  const who = new Map(assistants.assistants.map((a) => [a.slug, a.name]));
  const usual = new Map(assistants.pairings.map((p) => [p.role, who.get(p.defaultAssistant)]));
  const names = receptionistNames(
    rows.map((row) => ({
      slug: row.slug,
      brand: row.brand,
      label: named.get(row.slug)?.label,
      job: named.get(row.slug)?.job,
      assistant: usual.get(row.slug),
    })),
  );
  return (slug: string) => ({
    name: names.get(slug)?.name ?? slug,
    label: named.get(slug)?.label ?? null,
    job: names.get(slug)?.job ?? null,
  });
}

/** Lists the receptionists in the registry that the caller may reach. */
export const receptionistListOperation: Operation<typeof listInput, typeof listOutput> = {
  name: 'receptionist.list',
  description: 'List the receptionists of the instance with their slug, brand, name and state.',
  input: listInput,
  output: listOutput,
  surfaces: { cli: true, api: true, mcp: true },
  scopes: ['read'],
  mutates: false,
  async handler(ctx) {
    const all = await ctx.services.listReceptionists(ctx.home);
    const name = await namesOf(ctx.home, all);
    const rows = all.filter((row) => mayReach(ctx, row.slug));
    return { receptionists: rows.map(({ slug, brand, state }) => ({ slug, brand, ...name(slug), state })) };
  },
};

const renameInput = z.strictObject({
  slug: slugField,
  /** The new name; empty goes back to the default. */
  name: z
    .string()
    .trim()
    .max(RECEPTIONIST_NAME_MAX_LENGTH, `A name has at most ${RECEPTIONIST_NAME_MAX_LENGTH} characters.`)
    .refine((value) => !/[\p{C}\p{Zl}\p{Zp}]/u.test(value), 'A name is one line of plain text.'),
});

const renameOutput = z.strictObject({
  slug: z.string(),
  name: untrusted(z.string(), { source: 'operator' }),
});

/**
 * Renames a receptionist in the operator's lists (PANT-3519). The name is operator text for the operator only:
 * callers never hear it, no model is given it, and the receptionist answers as before, so no approval is asked.
 */
export const receptionistRenameOperation: Operation<typeof renameInput, typeof renameOutput> = {
  name: 'receptionist.rename',
  description:
    'Set the name the operator sees for a receptionist; an empty name goes back to the default. Callers never hear it.',
  input: renameInput,
  output: renameOutput,
  surfaces: { cli: true, api: true, mcp: true },
  scopes: ['write'],
  mutates: true,
  slugArg: 'slug',
  async handler(ctx, { slug, name }) {
    const all = await ctx.services.listReceptionists(ctx.home);
    if (!all.some((row) => row.slug === slug)) throw new OperationError(`${slug} is not a receptionist of this install.`);
    try {
      await writeReceptionistLabel(ctx.home, slug, name === '' ? null : name);
    } catch (error) {
      if (error instanceof AssistantsError) throw new OperationError(error.message);
      throw error;
    }
    return { slug, name: (await namesOf(ctx.home, all))(slug).name };
  },
};
