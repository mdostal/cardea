// "Talk it through" on the start page (PANT-3461): a new install holds its own setup interview. The interview needs
// a receptionist to hold it, so this makes one, the setup helper, without asking anything: the install's own model,
// answering off, recording off, no number and no calendar. It is not one of the receptionists somebody asked for.
//
//   setup.talk.start   the helper (made once) and the name of the interview to hold with it
//
// The talk itself is `talk.start` with `interview`, or the Talk page's voice; what it drafted is `intake.review` and
// `intake.apply`, which a person approves (D41, D110). Nothing the person says reaches this file.
import { z } from 'zod';
import { readAssistants } from '../../assistants/store.js';
import { extendUiSession } from '../../home/token.js';
import { emptyChecklist } from '../../intake/checklist.js';
import { markSetupHelper } from '../../intake/follow-up.js';
import { type InstallKnowledge, seed } from '../../intake/known.js';
import { SETUP_HELPER_BRAND, SETUP_HELPER_SLUG, SETUP_INTERVIEW } from '../../setup-chat/helper.js';
import { modelAnswers } from '../../setup-chat/model.js';
import { parseSlug } from '../../store/slug.js';
import { REACH_BROWSER_VOICE_KEY, REACH_PHONE_KEY } from '../../wizard/steps/reach.js';
import { ForbiddenOperationError, OperationError, RefusedOperationError } from '../registry.js';
import { mayReach, type Operation, type OperationContext } from '../types.js';
import { withKnowledge } from './knowledge-access.js';
import { NOT_RECORDED, setupRequest } from './setup.js';

const startInput = z.strictObject({
  /** Leaves the last interview as it is and begins another one. */
  fresh: z.boolean().default(false),
});
const startOutput = z.strictObject({
  slug: z.string(),
  interview: z.string(),
  /** True when the interview has answers already: the talk goes on where it stopped. */
  resumed: z.boolean(),
  /** True when that interview is over: its draft is ready to read and create. */
  finished: z.boolean(),
  /** True when the install has no model yet: nothing was made, and the talk waits for one. */
  needs_model: z.boolean(),
  /** True when the helper was made by this call. */
  made: z.boolean(),
});

/**
 * What this install holds already: the one company of its receptionists, what a person let callers hear, and the names
 * of its assistants. With several companies none of it is taken: whose talk this is, is asked.
 */
async function installKnowledge(ctx: OperationContext): Promise<InstallKnowledge> {
  const rows = (await ctx.services.listReceptionists(ctx.home)).filter(
    ({ slug, state }) => slug !== SETUP_HELPER_SLUG && state === 'ready',
  );
  const brands = new Set(rows.map(({ brand }) => brand.trim()).filter(Boolean));
  const [company] = brands;
  if (company === undefined || brands.size !== 1) return { facts: [], names: [] };
  const facts = new Map<string, InstallKnowledge['facts'][number]>();
  for (const { slug } of rows) {
    // Nothing known is not an error: the talk asks.
    const entries = await withKnowledge(ctx, slug, (knowledge) => knowledge.listEntries({ public: true })).catch(
      () => [],
    );
    for (const { kind, title, body } of entries) facts.set(`${title}\n${body}`, { kind, title, body });
  }
  const { assistants } = await readAssistants(ctx.home).catch(() => ({ assistants: [] }));
  return { company, facts: [...facts.values()], names: assistants.map(({ name }) => name) };
}

/** Makes the helper when it is not there; undefined when no model was chosen yet. */
async function helper(ctx: OperationContext): Promise<boolean | undefined> {
  const rows = await ctx.services.listReceptionists(ctx.home);
  if (rows.some((row) => row.slug !== SETUP_HELPER_SLUG && !mayReach(ctx, row.slug))) {
    throw new ForbiddenOperationError('setup.talk.start');
  }
  const found = rows.find((row) => row.slug === SETUP_HELPER_SLUG);
  if (found?.state === 'ready') return false;
  if (found !== undefined) {
    throw new RefusedOperationError(
      `The setup helper is ${found.state}. Run cardea doctor, or set up by typing instead.`,
    );
  }
  const chats = ctx.services.setupChat;
  if (chats === undefined) throw new RefusedOperationError('This build has no setup talk.');
  const model = await chats.choice(ctx.home);
  if (model === undefined) return undefined;
  const { keysLater: _, ...base } = setupRequest(ctx, {
    slug: SETUP_HELPER_SLUG,
    brand: SETUP_HELPER_BRAND,
    blurb: 'Helps you set up, and answers nobody else.',
    type: 'incoming-calls',
    [REACH_PHONE_KEY]: false,
    [REACH_BROWSER_VOICE_KEY]: false,
    ...NOT_RECORDED,
    ...modelAnswers(chats.registry, model),
  });
  const made = await ctx.services.createReceptionist(ctx.home, { ...base, keysLater: true });
  if (!made.ok) throw new OperationError(made.reason);
  const helperSlug = parseSlug(SETUP_HELPER_SLUG);
  if (helperSlug.ok) markSetupHelper(ctx.home, helperSlug.slug);
  return true;
}

export const setupTalkStartOperation: Operation<typeof startInput, typeof startOutput> = {
  name: 'setup.talk.start',
  description:
    'Get ready to set up by talking: makes the setup helper once (answering and recording off) and says which interview to hold with it. The talk only drafts; creating receptionists from it is intake.apply, which a person approves.',
  input: startInput,
  output: startOutput,
  surfaces: { cli: true, api: true, mcp: true },
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { fresh }) {
    const made = await helper(ctx);
    if (made === undefined) {
      return {
        slug: SETUP_HELPER_SLUG,
        interview: 'setup-1',
        resumed: false,
        finished: false,
        needs_model: true,
        made: false,
      };
    }
    if (ctx.receptionists !== undefined && ctx.tokenId !== undefined) {
      extendUiSession(ctx.home, ctx.tokenId, SETUP_HELPER_SLUG);
    }
    const slug = parseSlug(SETUP_HELPER_SLUG);
    if (!slug.ok || ctx.services.intakes === undefined) {
      throw new RefusedOperationError('Setup interviews are not available here.');
    }
    const intakes = await ctx.services.intakes(ctx.home, slug.slug);
    const held = (await intakes.list()).filter(({ name }) => SETUP_INTERVIEW.test(name));
    const number = Math.max(0, ...held.map(({ name }) => Number(name.split('-').at(-1))));
    const last = held.find(({ name }) => name === `setup-${number}`);
    if (last !== undefined && !fresh) {
      return {
        slug: SETUP_HELPER_SLUG,
        interview: last.name,
        resumed: last.sessions > 0,
        finished: last.state === 'finished',
        needs_model: false,
        made,
      };
    }
    // It starts with what is known, so that it asks only for the rest.
    const checklist = emptyChecklist();
    seed(checklist, await installKnowledge(ctx));
    await intakes.prepare(`setup-${number + 1}`, checklist);
    return {
      slug: SETUP_HELPER_SLUG,
      interview: `setup-${number + 1}`,
      resumed: false,
      finished: false,
      needs_model: false,
      made,
    };
  },
};
