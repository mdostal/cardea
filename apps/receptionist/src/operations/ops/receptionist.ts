import type { Answers } from '@cardea/conversation';
import { z } from 'zod';
import { readAssistantsIfAny } from '../../assistants/store.js';
import { untrusted } from '../../control/untrusted.js';
import { extendUiSession } from '../../home/token.js';
import { SETUP_STOPPED } from '../../wizard/runner.js';
import { contextAsksAreEmpty } from '../../wizard/steps/context-asks.js';
import { readsInside, roleChoiceOf, roleWallCrossings } from '../../wizard/steps/roles.js';
import { soundIsDefault } from '../../wizard/steps/sound.js';
import { ForbiddenOperationError, OperationError, RefusedOperationError } from '../registry.js';
import { mayReach, type Operation } from '../types.js';
import { blurbField, brandField, receptionistStateField, slugField } from './fields.js';
import { answerValue, notesOf, plainSetup, setupNotes, setupRequest } from './setup.js';

// The setup answers document: the identity answers and every other answer of the wizard's plan.
const addInput = z.object({ slug: slugField, brand: brandField, blurb: blurbField }).catchall(answerValue);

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
function addSummary(answers: Answers): string {
  const said = (key: string) => {
    const value = answers[key];
    return typeof value === 'string' && value.trim() !== '' ? quoted(value) : undefined;
  };
  const given = (key: string) => (said(key) === undefined ? undefined : 'given');
  const role = roleChoiceOf(answers);
  const parts = [
    `Create the receptionist ${said('brand') ?? 'without a name'} (${String(answers.slug)})`,
    ...(role.audience === 'inside' ? ['for the team only'] : []),
    ...[
      ['kind', said('type')],
      ['role', said('role.template')],
      ['reads knowledge', said('role.knowledge')],
      ['assistant', said('assistant.name') ?? (role.assistant === undefined ? undefined : quoted(role.assistant))],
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
  return `${parts.join('; ')}.`;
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
  approvalRequiredWhen: async (answers, check) => {
    const given = plainSetup.answers(answers);
    if (!soundIsDefault(given) || !contextAsksAreEmpty(given)) return true;
    const role = roleChoiceOf(given);
    if (readsInside(role)) return true;
    if (role.assistant === given.slug || check === undefined) return false;
    return roleWallCrossings(given, (await readAssistantsIfAny(check.home)).pairings).length > 0;
  },
  approvalRequiredWhenLabel:
    'persona.sound other than casual, persona.offers given, any context_asks line given, a role for the team only or reading internal levels, or a pairing across the wall',
  precheck: async (check, answers) =>
    check.services.receptionistProblem?.(check.home, {
      answers: plainSetup.answers(answers),
      keysLater: true,
      by: { actor: 'operator', via: 'api' },
    }),
  approvalSummary: (answers) => addSummary(plainSetup.answers(answers)),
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
      extendUiSession(ctx.home, ctx.tokenId, result.slug);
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
