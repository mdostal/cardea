import type { Answers } from '@cardea/conversation';
import { z } from 'zod';
import { ROLE_AUDIENCES } from '../../assistants/model.js';
import { operatorNameField } from '../../assistants/names.js';
import {
  type ReceptionistCard,
  readAssistantsIfAny,
  readReceptionistCards,
  readShownNames,
  writeOperatorName,
} from '../../assistants/store.js';
import { withApprovalsStore } from '../../control/approvals/store.js';
import { untrusted } from '../../control/untrusted.js';
import type { HomePath } from '../../home/resolve.js';
import { extendUiSession } from '../../home/token.js';
import { SETUP_STOPPED } from '../../wizard/runner.js';
import { contextAsksAreEmpty } from '../../wizard/steps/context-asks.js';
import { recordingWordsAreOwn } from '../../wizard/steps/recording.js';
import {
  assistantsOf,
  normalizeRoleAnswers,
  roleApprovalSummary,
  roleChoicesOf,
  rolesNeedPerson,
  roleWallCrossings,
  wallRefusal,
} from '../../wizard/steps/roles.js';
import { soundIsDefault } from '../../wizard/steps/sound.js';
import { ForbiddenOperationError, OperationError, RefusedOperationError, RejectedApprovalError } from '../registry.js';
import { mayReach, type Operation } from '../types.js';
import { blurbField, brandField, receptionistStateField, slugField } from './fields.js';
import { adapterName, listed, nameInText } from './plain-words.js';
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
  const llm = answers['adapters.llm'];
  const parts = [
    roleApprovalSummary(answers),
    ...[
      ['short name', said('slug')],
      ['AI model:', typeof llm === 'string' ? adapterName(llm) : undefined],
      ['sound', said('persona.sound')],
      ['what it may offer', given('persona.offers')],
      ['greeting', given('screening.greeting')],
      ['own sentence for recorded calls', given('recording.own_sentence')],
      ['passes calls to', said('forward.number')],
      ...Object.keys(answers)
        .filter((key) => key.startsWith('context_asks.') && typeof answers[key] === 'string')
        .map((key) => [`${key.slice('context_asks.'.length).replaceAll('_', ' ')} line`, given(key)] as const),
    ].flatMap(([label, value]) => (value === undefined ? [] : [`${label} ${value}`])),
    ...(answers['recording.audio_default'] === true ? ['records call audio'] : []),
  ];
  return parts;
}

/** `Create Robin for Sample Bikes`, with the warning about the wall as things are stored now (D41). */
async function addSummary(answers: z.infer<typeof addInput>, home?: HomePath): Promise<string> {
  const given = plainSetup.answers(answers);
  const roles = normalizeRoleAnswers(given);
  const wall =
    home === undefined || !roles.ok
      ? undefined
      : wallRefusal(roleWallCrossings(roles.answers, await readAssistantsIfAny(home)));
  // The operator names them here or in the setup talk; each name stays one line and cannot pass for our own words.
  const brand = nameInText(answers.brand);
  const all = roles.ok ? roles.answers : given;
  const assistants = assistantsOf(all);
  const who = roleChoicesOf(all).map((role) => assistants.find((one) => one.slug === role.assistant)?.name);
  const named = [...new Set(who.filter((name) => name !== undefined))].map(nameInText);
  const line = `Create ${named.length === 0 ? 'a receptionist' : listed(named)} for ${brand}`;
  return wall === undefined ? line : `${line}. ${wall}`;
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
    // So does an own sentence for recorded calls (PANT-4294); the ready-made wordings are our own text.
    if (!soundIsDefault(given) || !contextAsksAreEmpty(given) || recordingWordsAreOwn(given)) return true;
    const roles = normalizeRoleAnswers(given);
    // Answers the plan refuses anyway: the setup says why, and nothing is created.
    if (!roles.ok) return false;
    return rolesNeedPerson(roles.answers, check === undefined ? undefined : await readAssistantsIfAny(check.home));
  },
  // The roles and assistants in words: what a person approves is on the approval itself (PANT-3395).
  approvalSummary: (answers, check) => addSummary(answers, check?.home),
  approvalRequiredWhenLabel:
    'persona.sound other than casual, persona.offers given, any context_asks line given, an own sentence for recorded calls, a role for the team only or reading internal levels, a pairing across the wall, or an assistant described in own words',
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
      /** What the operator calls it (PANT-3519): their own name for it, or who answers and what it does. */
      name: untrusted(z.string(), { source: 'operator' }),
      /** True when the operator gave the name; false for the usual one. */
      named: z.boolean(),
      state: receptionistStateField,
      /** The role template it works as (`roles.templates`), worked out when none is stored; null for the setup helper. */
      job: z.string().nullable(),
      /** `outside` talks with guests; `inside` works for the team only. Null when it could not be read. */
      audience: z.enum(ROLE_AUDIENCES).nullable(),
      /** Who answers by default (PANT-3747); `picture` when its face has a still picture to draw. */
      assistant: z
        .strictObject({ id: z.string(), name: untrusted(z.string(), { source: 'operator' }), picture: z.boolean() })
        .nullable(),
      /** The phone lines it answers now, as `numbers.list` names them by `id`. */
      line_ids: z.array(z.string()),
    }),
  ),
});

/** Lists the receptionists in the registry that the caller may reach. */
export const receptionistListOperation: Operation<typeof listInput, typeof listOutput> = {
  name: 'receptionist.list',
  description:
    'List the receptionists of the instance with their slug, brand, the name the operator calls each by, state, job, audience, who answers and whether they have a still picture, and the ids of their phone lines.',
  input: listInput,
  output: listOutput,
  surfaces: { cli: true, api: true, mcp: true },
  scopes: ['read'],
  mutates: false,
  async handler(ctx) {
    const rows = (await ctx.services.listReceptionists(ctx.home)).filter((row) => mayReach(ctx, row.slug));
    // What cannot be read leaves each on its short name rather than taking the list away.
    const cards = await readReceptionistCards(
      ctx.home,
      rows.map((row) => row.slug),
    ).catch(() => new Map<string, ReceptionistCard>());
    return {
      receptionists: rows.map(({ slug, brand, state }) => {
        const card = cards.get(slug);
        const assistant = card?.assistant ?? null;
        return {
          slug,
          brand,
          name: card?.name ?? slug,
          named: card?.named ?? false,
          state,
          job: card?.job ?? null,
          audience: card?.audience ?? null,
          assistant: assistant && { id: assistant.slug, name: assistant.name, picture: assistant.picture },
          line_ids: card?.lines ?? [],
        };
      }),
    };
  },
};

const renameInput = z.strictObject({
  slug: slugField,
  /** Left out or empty: back to the usual name. */
  name: operatorNameField.default(''),
});
const renameOutput = z.strictObject({
  slug: z.string(),
  /** The name now shown; longer than what was asked for when another receptionist has the same. */
  name: untrusted(z.string(), { source: 'operator' }),
  named: z.boolean(),
});

/** Changes what the operator calls a receptionist (PANT-3519). Nothing a caller hears or a model reads changes. */
export const receptionistRenameOperation: Operation<typeof renameInput, typeof renameOutput> = {
  name: 'receptionist.rename',
  description:
    'Change the name the operator sees for one receptionist, at most 60 characters; with no name it goes back to the usual one, who answers and what it does. Callers never hear this name and it is not part of any instruction. Its slug, the business name and the assistant that answers stay as they are.',
  input: renameInput,
  output: renameOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { slug, name }) {
    if (!(await writeOperatorName(ctx.home, slug, name === '' ? null : name))) {
      throw new OperationError(`There is no receptionist ${slug}; check cardea receptionist list.`);
    }
    const reach = (await ctx.services.listReceptionists(ctx.home)).filter((row) => mayReach(ctx, row.slug));
    const names = await readShownNames(
      ctx.home,
      reach.map((row) => row.slug),
    );
    return { slug, ...(names.get(slug) ?? { name: slug, named: false }) };
  },
};
