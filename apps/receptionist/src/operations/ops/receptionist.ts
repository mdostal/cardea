import type { Answers } from '@cardea/conversation';
import { z } from 'zod';
import { wallWarning } from '../../assistants/model.js';
import { readAssistantsIfAny } from '../../assistants/store.js';
import { withApprovalsStore } from '../../control/approvals/store.js';
import { untrusted } from '../../control/untrusted.js';
import type { HomePath } from '../../home/resolve.js';
import { extendUiSession } from '../../home/token.js';
import { SETUP_STOPPED } from '../../wizard/runner.js';
import { contextAsksAreEmpty } from '../../wizard/steps/context-asks.js';
import { readsInside, roleChoiceOf, roleWallCrossings } from '../../wizard/steps/roles.js';
import { soundIsDefault } from '../../wizard/steps/sound.js';
import { ForbiddenOperationError, OperationError, RefusedOperationError, RejectedApprovalError } from '../registry.js';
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
 * The words given are quoted; nothing here is a protected value, which is never an answer.
 */
function addSummary(answers: Answers): string {
  const said = (key: string) => {
    const value = answers[key];
    return typeof value === 'string' && value.trim() !== '' ? quoted(value) : undefined;
  };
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
      ['may offer', said('persona.offers')],
      ['greeting', said('screening.greeting')],
      ['passes calls to', said('forward.number')],
      ...Object.keys(answers)
        .filter((key) => key.startsWith('context_asks.'))
        .map((key) => [key.slice('context_asks.'.length).replaceAll('_', ' '), said(key)] as const),
    ].flatMap(([label, value]) => (value === undefined ? [] : [`${label} ${value}`])),
    ...(answers['recording.audio_default'] === true ? ['records call audio'] : []),
  ];
  return `${parts.join('; ')}.`;
}

/**
 * The role a person has to approve, in plain words with the warning about the wall; undefined for a role that
 * needs nobody (D41).
 */
async function roleInWords(answers: z.infer<typeof addInput>, home?: HomePath): Promise<string | undefined> {
  const given = plainSetup.answers(answers);
  const role = roleChoiceOf(given);
  const crossings = home === undefined ? [] : roleWallCrossings(given, (await readAssistantsIfAny(home)).pairings);
  if (!readsInside(role) && crossings.length === 0) return undefined;
  const reads = readsInside(role)
    ? `a role for the team that may read information that must not leave${role.knowledge === undefined ? '' : ` (${role.knowledge.join(', ')})`}`
    : 'a role for people outside';
  const name = role.shared?.name;
  return [
    `Create ${answers.slug}, ${reads}, held by assistant ${role.assistant}${name === undefined ? '' : ` ("${name}")`}.`,
    ...(crossings.length === 0 ? [] : [wallWarning(answers.slug, crossings)]),
  ].join(' ');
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
  // The role and its wall first, then what is created and every answer that made it wait.
  approvalSummary: async (answers, check) =>
    [await roleInWords(answers, check?.home), addSummary(plainSetup.answers(answers))].filter(Boolean).join(' '),
  setup: { ...plainSetup, wizard: 'add' },
  async handler(ctx, answers) {
    if (ctx.receptionists !== undefined) {
      const rows = await ctx.services.listReceptionists(ctx.home);
      if (rows.some((row) => !mayReach(ctx, row.slug))) throw new ForbiddenOperationError('receptionist.add');
    }
    if (ctx.approvalId !== undefined) {
      // What was approved is what is made: a role that reads or crosses more now than its approval said is refused.
      const id = ctx.approvalId;
      const words = await roleInWords(answers, ctx.home);
      const approved = await withApprovalsStore(ctx.home, (store) => store.get(id));
      if (words !== undefined && approved?.summary !== words) {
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
