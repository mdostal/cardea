import { z } from 'zod';
import { readAssistantsIfAny } from '../../assistants/store.js';
import { untrusted } from '../../control/untrusted.js';
import { extendUiSession } from '../../home/token.js';
import { SETUP_STOPPED } from '../../wizard/runner.js';
import { contextAsksAreEmpty } from '../../wizard/steps/context-asks.js';
import { normalizeRoleAnswers, roleApprovalSummary, rolesNeedPerson } from '../../wizard/steps/roles.js';
import { soundIsDefault } from '../../wizard/steps/sound.js';
import { ForbiddenOperationError, OperationError, RefusedOperationError } from '../registry.js';
import { mayReach, type Operation } from '../types.js';
import { blurbField, brandField, receptionistStateField, slugField } from './fields.js';
import { answerValue, notesOf, plainSetup, setupNotes, setupRequest } from './setup.js';

// The setup answers document: the identity answers and every other answer of the wizard's plan.
const addInput = z.object({ slug: slugField, brand: brandField, blurb: blurbField.default('') }).catchall(answerValue);

const addOutput = z.strictObject({ slug: z.string(), recovered: z.boolean(), ...setupNotes, next: z.string() });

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
  approvalSummary: (answers) => roleApprovalSummary(plainSetup.answers(answers)),
  approvalRequiredWhenLabel:
    'persona.sound other than casual, persona.offers given, any context_asks line given, a role for the team only or reading internal levels, a pairing across the wall, or an assistant described in own words',
  setup: { ...plainSetup, wizard: 'add' },
  async handler(ctx, answers) {
    if (ctx.receptionists !== undefined) {
      const rows = await ctx.services.listReceptionists(ctx.home);
      if (rows.some((row) => !mayReach(ctx, row.slug))) throw new ForbiddenOperationError('receptionist.add');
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
      state: receptionistStateField,
    }),
  ),
});

/** Lists the receptionists in the registry that the caller may reach. */
export const receptionistListOperation: Operation<typeof listInput, typeof listOutput> = {
  name: 'receptionist.list',
  description: 'List the receptionists of the instance with their slug, brand and state.',
  input: listInput,
  output: listOutput,
  surfaces: { cli: true, api: true, mcp: true },
  scopes: ['read'],
  mutates: false,
  async handler(ctx) {
    const rows = (await ctx.services.listReceptionists(ctx.home)).filter((row) => mayReach(ctx, row.slug));
    return { receptionists: rows.map(({ slug, brand, state }) => ({ slug, brand, state })) };
  },
};
