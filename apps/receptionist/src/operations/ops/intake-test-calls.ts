// A test call for each receptionist the interview made (S16-12, PANT-3292), on the control surfaces.
// `intake.rehearse` plays the five simulated callers to a receptionist, scores each call with the judge model and
// runs the improvement loop (D106) on the weakest one until every area reaches the bar or five rounds pass; it keeps
// the result and offers a real test call with its own try list. `intake.test_calls` is the setup page: one line per
// receptionist with rehearsed, score, real call done and live, and the advice to go live or not yet.
//
// Nothing here turns responding on. `response_rules.may_respond` is protected (D41): the loop holds any change to it
// in an approval, and going live stays the person's own `cardea settings set`. Output holds slugs, scores, area
// names, fixed text and approval ids only: no word of a simulated call reaches it.
import { LlmError } from '@cardea/conversation';
import { z } from 'zod';
import { CallJudgeError, type CallScore } from '../../calls/judge.js';
import { JUDGE_AREAS, type JudgeArea, type JudgeInput, measureCall } from '../../calls/judge-facts.js';
import { withApprovalsStore } from '../../control/approvals/store.js';
import { CallImproveError, type CallImprover } from '../../core/call-improve.js';
import { improveCall } from '../../core/improve.js';
import type { BookingMode } from '../../intake/apply.js';
import { readRehearsal, writeRehearsal } from '../../intake/rehearsal-store.js';
import {
  answersRealCallers,
  type RehearsalDeps,
  type RehearsalFacts,
  type RehearsalOutcome,
  rehearse,
  SETUP_ADVICE,
  type SetupLine,
  SIM_CALLER_KINDS,
  setupLineOf,
  setupPageText,
  testCallOfferOf,
} from '../../intake/test-calls.js';
import { listTestCalls } from '../../meetings/test-call-store.js';
import type { Slug } from '../../store/slug.js';
import { OperationError } from '../registry.js';
import { maySeeSensitive, type Operation, type OperationContext } from '../types.js';
import { slugField } from './fields.js';

const count = z.number().int();
const areaField = z.enum(JUDGE_AREAS as [JudgeArea, ...JudgeArea[]]);

const weakOutput = z.strictObject({ area: areaField, score: count, words: z.string(), add: z.string() });

export const rehearsalOutput = z.strictObject({
  callers: z.array(z.strictObject({ kind: z.enum(SIM_CALLER_KINDS), score: count })),
  score: count,
  areas: z.array(z.strictObject({ area: areaField, score: count })),
  floors: z.array(z.string()),
  rounds: count,
  applied: count,
  proposed: count,
  /** Approvals holding protected changes the loop drafted; they apply only once a person approves them. */
  held: z.array(z.string()),
  at_bar: z.boolean(),
  weak: z.array(weakOutput),
});

export const offerOutput = z.strictObject({
  items: z.array(z.strictObject({ id: z.string(), try: z.string(), expect: z.string() })),
  book: z.string(),
});

export const formatRehearsal = (outcome: RehearsalOutcome): z.infer<typeof rehearsalOutput> => ({
  callers: outcome.callers,
  score: outcome.score,
  areas: JUDGE_AREAS.flatMap((area) => {
    const score = outcome.areas[area];
    return score === undefined ? [] : [{ area, score }];
  }),
  floors: outcome.floors,
  rounds: outcome.rounds,
  applied: outcome.applied,
  proposed: outcome.proposed,
  held: outcome.held,
  at_bar: outcome.atBar,
  weak: outcome.weak,
});

/** Why a rehearsal could not run, in fixed text with the next step. */
export function whyNotRehearsed(slug: string, error: unknown): string {
  if (
    error instanceof CallJudgeError ||
    error instanceof CallImproveError ||
    // A settings error (its name, so this module stays out of the settings block's importers).
    (error instanceof Error && error.name === 'SettingsError')
  ) {
    return error.message;
  }
  if (error instanceof LlmError)
    return `A model did not answer (${error.kind}). Run cardea intake rehearse ${slug} again.`;
  if (error instanceof OperationError) return error.message;
  return `The rehearsal stopped on an error. Run cardea intake rehearse ${slug} again.`;
}

/** The judge's input with nothing said yet: what each simulated call is judged against (its public knowledge). */
async function emptyCall(ctx: OperationContext, slug: Slug): Promise<{ call: JudgeInput; score: CallScore }> {
  const knowledge = (await (await ctx.services.publicKnowledge?.(ctx.home, slug))?.list?.()) ?? [];
  const call: JudgeInput = {
    lines: [],
    endedAt: 0,
    openingSeconds: null,
    outcome: 'ended',
    booked: false,
    cutShort: false,
    mustAnnounce: false,
    forwardedWithoutLeave: false,
    notes: '',
    privateTitles: [],
    knowledge,
  };
  return { call, score: { score: 0, before_floors: 0, floors: [], areas: [], facts: measureCall(call), dropped: 0 } };
}

async function entriesOf(ctx: OperationContext, slug: Slug): Promise<number> {
  return ((await (await ctx.services.publicKnowledge?.(ctx.home, slug))?.list?.()) ?? []).length;
}

/** The facts of a stored receptionist that shape its callers and try list. */
export async function factsOf(ctx: OperationContext, slug: Slug): Promise<RehearsalFacts & { entries: number }> {
  const shown = await ctx.services.showSettings(ctx.home, slug);
  if (!shown.ok) throw new OperationError(shown.reason);
  const value = (key: string) => shown.settings.find(({ setting }) => setting === key)?.value;
  const mode = value('booking.mode');
  const booking: BookingMode = mode === 'book' || mode === 'hold' ? mode : 'off';
  const audience = value('persona.audience');
  return {
    slug,
    booking,
    ...(audience === 'inside' || audience === 'outside' ? { audience } : {}),
    entries: await entriesOf(ctx, slug),
  };
}

/**
 * Rehearses `one` with the judge model and the improvement loop, and keeps the result. Throws when either is not
 * available (no judge model chosen, a model failed): the caller says why and what to run.
 */
export async function rehearseReceptionist(ctx: OperationContext, one: RehearsalFacts): Promise<RehearsalOutcome> {
  const slug = one.slug as Slug;
  const open = ctx.services.callImprover;
  const historyOf = ctx.services.improveHistory;
  if (open === undefined || historyOf === undefined) {
    throw new OperationError('Rehearsing is not available in this process.');
  }
  const by = { actor: ctx.actor, via: ctx.via, ...(ctx.confirmedVia ? { confirmedVia: ctx.confirmedVia } : {}) };
  let player: CallImprover | undefined;
  try {
    player = await open(ctx.home, slug, await emptyCall(ctx, slug));
    const playing = player;
    const deps: RehearsalDeps = {
      play: (_slug, caller) => playing.play(caller.lines),
      async improve(_slug, scored, maxRounds) {
        const history = await historyOf(ctx.home, slug, by);
        const options = await history.options();
        const improver = await open(ctx.home, slug, scored);
        try {
          const ran = await improveCall(
            {
              draft: improver.draft,
              simulate: improver.simulate,
              adversarial: improver.adversarial,
              history,
              proposals: {
                add: async (proposal) => {
                  await history.proposals.add(proposal);
                },
              },
              approvals: { request: (req) => withApprovalsStore(ctx.home, (store) => store.request(req)) },
            },
            { lines: scored.call.lines, score: scored.score },
            {
              receptionistSlug: slug,
              surface: ctx.via,
              modes: options.auto,
              bar: options.bar,
              maxRounds,
              budgetCents: options.budget_cents,
            },
          );
          return {
            applied: ran.applied.length,
            proposed: ran.proposed.length,
            held: ran.held?.id ?? null,
            rounds: ran.rounds,
          };
        } finally {
          await improver.close();
        }
      },
    };
    const outcome = await rehearse(deps, one);
    writeRehearsal(ctx.home, slug, outcome);
    return outcome;
  } finally {
    await player?.close();
  }
}

const rehearseInput = z.strictObject({ slug: slugField });

const rehearseOutput = z.strictObject({
  receptionist: z.string(),
  rehearsal: rehearsalOutput,
  offer: offerOutput,
  next: z.string(),
});

export const intakeRehearseOperation: Operation<typeof rehearseInput, typeof rehearseOutput> = {
  name: 'intake.rehearse',
  description:
    'Rehearse a receptionist with five simulated callers (a good fit, a poor fit, a pushy seller, a friendly would-be partner and one who asks something it cannot know): each call is scored by judge.model, and the improvement loop works on the weakest until every area reaches improve.bar or five rounds pass. Keeps the result for the setup page and offers one real test call with its own try list. Never turns responding on; a protected change waits for a person. Spends at most improve.budget_cents a round. Requires read_sensitive.',
  input: rehearseInput,
  output: rehearseOutput,
  slugArg: 'slug',
  scopes: ['read_sensitive', 'write'],
  surfaces: { cli: true, api: true, mcp: true },
  mutates: true,
  async handler(ctx, { slug }) {
    if (!maySeeSensitive(ctx)) throw new OperationError('intake.rehearse needs the read_sensitive scope.');
    const facts = await factsOf(ctx, slug);
    let outcome: RehearsalOutcome;
    try {
      outcome = await rehearseReceptionist(ctx, facts);
    } catch (error) {
      throw new OperationError(whyNotRehearsed(slug, error));
    }
    const offer = testCallOfferOf(facts, facts.entries);
    return {
      receptionist: slug,
      rehearsal: formatRehearsal(outcome),
      offer: { items: offer.items, book: offer.book },
      next: outcome.held[0] !== undefined ? `cardea approvals approve ${outcome.held[0]}` : offer.book,
    };
  },
};

const pageInput = z.strictObject({ slug: slugField.optional() });

const pageRow = z.strictObject({
  receptionist: z.string(),
  rehearsed: z.boolean(),
  score: count.nullable(),
  real_call_done: z.boolean(),
  live: z.boolean(),
  advice: z.enum(SETUP_ADVICE),
  weak: z.array(weakOutput),
  offer: offerOutput,
  next: z.string(),
});

const pageOutput = z.strictObject({
  receptionists: z.array(pageRow),
  /** The page as plain text: fixed words, slugs and scores only. */
  page: z.string(),
});

export const afterApplyOutput = z.strictObject({
  receptionist: z.string(),
  /** Null when the rehearsal could not run; `why` then says why and what to run. */
  rehearsal: rehearsalOutput.nullable(),
  why: z.string().nullable(),
  offer: offerOutput,
});

/**
 * What apply ends with for each receptionist it made (S16.120): a rehearsal and its own real test call offer. A
 * rehearsal that cannot run (no judge model chosen yet, a model failed) is reported, never a failed apply.
 */
export async function testCallsAfterApply(
  ctx: OperationContext,
  slugs: readonly Slug[],
): Promise<z.infer<typeof afterApplyOutput>[]> {
  const out: z.infer<typeof afterApplyOutput>[] = [];
  for (const slug of slugs) {
    const facts = await factsOf(ctx, slug);
    const offer = testCallOfferOf(facts, facts.entries);
    let rehearsal: z.infer<typeof rehearsalOutput> | null = null;
    let why: string | null = null;
    try {
      rehearsal = formatRehearsal(await rehearseReceptionist(ctx, facts));
    } catch (error) {
      why = whyNotRehearsed(slug, error);
    }
    out.push({ receptionist: slug, rehearsal, why, offer: { items: offer.items, book: offer.book } });
  }
  return out;
}

type PageRow = z.infer<typeof pageRow>;

/** The setup page line of one receptionist, from what is stored. */
export async function setupLineFor(ctx: OperationContext, slug: Slug): Promise<SetupLine> {
  const shown = await ctx.services.showSettings(ctx.home, slug);
  if (!shown.ok) throw new OperationError(shown.reason);
  const settings = Object.fromEntries(shown.settings.map(({ setting, value }) => [setting, value]));
  const stored = readRehearsal(ctx.home, slug);
  return setupLineOf({
    slug,
    rehearsal: stored?.outcome ?? null,
    realCallDone: listTestCalls(ctx.home, slug).some((brief) => brief.result !== null),
    live: answersRealCallers(settings),
  });
}

export const intakeTestCallsOperation: Operation<typeof pageInput, typeof pageOutput> = {
  name: 'intake.test_calls',
  description:
    'Show the setup page: one line per receptionist with whether it was rehearsed, its rehearsal score, whether a real test call was held and whether it answers real callers, its test call offer, and the advice: go live at 70 or more in every area, not yet below that with each weak area and what a person can add.',
  input: pageInput,
  output: pageOutput,
  slugArg: 'slug',
  scopes: ['read'],
  surfaces: { cli: true, api: true, mcp: true },
  mutates: false,
  async handler(ctx, { slug }) {
    const slugs =
      slug !== undefined
        ? [slug]
        : (await ctx.services.listReceptionists(ctx.home)).map((row) => slugField.parse(row.slug));
    const lines: SetupLine[] = [];
    const rows: PageRow[] = [];
    for (const one of slugs) {
      const line = await setupLineFor(ctx, one);
      const facts = await factsOf(ctx, one);
      const offer = testCallOfferOf(facts, facts.entries);
      lines.push(line);
      rows.push({
        receptionist: one,
        rehearsed: line.rehearsed,
        score: line.score,
        real_call_done: line.realCallDone,
        live: line.live,
        advice: line.advice,
        weak: line.weak,
        offer: { items: offer.items, book: offer.book },
        next: line.next,
      });
    }
    return { receptionists: rows, page: setupPageText(lines) };
  },
};
