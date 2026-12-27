// S16-12 (PANT-3292): a test call for each receptionist the interview made. After apply, five simulated callers
// rehearse each receptionist, the weakest call is improved up to the bar (at most five rounds), and each is
// offered its own real test call. It answers real callers only once a person says so. Fixtures are placeholders.
import { describe, expect, it } from 'vitest';
import type { CallScore } from '../../src/calls/judge.js';
import { JUDGE_AREAS, JUDGE_WEIGHTS, type JudgeArea, type JudgeInput } from '../../src/calls/judge-facts.js';
import type { PendingApproval } from '../../src/control/approvals/port.js';
import { IMPROVE_MAX_ROUNDS, improveCall, memoryHistory } from '../../src/core/improve.js';
import { planIntake, settingsOf } from '../../src/intake/apply.js';
import { type Answer, type Checklist, emptyChecklist } from '../../src/intake/checklist.js';
import {
  answersRealCallers,
  type RehearsalDeps,
  type RehearsalFacts,
  rehearse,
  rehearseAfterApply,
  type ScoredRehearsal,
  SIM_CALLER_KINDS,
  setupLineOf,
  setupPageText,
  simulatedCallersOf,
} from '../../src/intake/test-calls.js';

const FACTS: CallScore['facts'] = {
  reply_seconds_median: 1,
  reply_seconds_slowest: 2,
  replies: 2,
  echoing_replies: 0,
  opening_seconds: 2,
  opening_repeats: 0,
  questions_asked: 1,
  offers: 0,
  knowledge_used: 0,
  questions_heard: 1,
  unanswered_questions: 0,
  end_requests_refused: 0,
  seconds_to_close: 3,
};

const known = (value: string, more: Partial<Answer> = {}): Answer => ({ state: 'known', value, quote: value, ...more });

function twoReceptionists(): Checklist {
  const list = emptyChecklist();
  list.company.company_name = known('Example Shop');
  list.company.business = known('a small repair shop');
  list.company.how_many = known('two');
  list.company.booking = known('hold', { choice: 'hold' });
  list.receptionists = [
    {
      id: 'r1',
      label: 'Front desk',
      items: {
        purpose: known('tell customers how a repair is going'),
        levels: known('customers', { choice: 'outside' }),
      },
    },
    {
      id: 'r2',
      label: 'Team line',
      items: { purpose: known('help the team on the road'), levels: known('our own team', { choice: 'inside' }) },
    },
  ];
  return list;
}

const input = (lines: readonly string[]): JudgeInput => ({
  lines: lines.map((text, i) => ({ n: i + 1, role: i % 2 === 0 ? 'party' : 'assistant', text, at: i * 3 })),
  endedAt: lines.length * 3,
  openingSeconds: 2,
  outcome: 'message_taken',
  booked: false,
  cutShort: false,
  mustAnnounce: false,
  forwardedWithoutLeave: false,
  notes: '',
  privateTitles: [],
  knowledge: [],
});

const scoreOf = (named: Partial<Record<JudgeArea, number>>, fallback: number): CallScore => {
  const of = (area: JudgeArea) => named[area] ?? fallback;
  const weight = JUDGE_AREAS.reduce((n, area) => n + JUDGE_WEIGHTS[area], 0);
  const score = Math.round(JUDGE_AREAS.reduce((n, area) => n + of(area) * JUDGE_WEIGHTS[area], 0) / weight);
  return {
    score,
    before_floors: score,
    floors: [],
    areas: JUDGE_AREAS.map((area) => ({
      area,
      weight: JUDGE_WEIGHTS[area],
      score: of(area),
      measured: of(area),
      marks: [],
    })),
    facts: FACTS,
    dropped: 0,
  };
};

/** A receptionist whose areas rise by `step` every time the loop applies a change, up to 100. */
function fakeDeps(start: Partial<Record<JudgeArea, number>>, fallback: number, step: number, applies = true) {
  let level = 0;
  const played: string[] = [];
  const improved: number[] = [];
  const deps: RehearsalDeps = {
    play: async (slug, caller) => {
      played.push(`${slug}:${caller.kind}`);
      const lift = (n: number) => Math.min(100, n + level * step);
      const areas = Object.fromEntries(JUDGE_AREAS.map((a) => [a, lift(start[a] ?? fallback)]));
      return { call: input(caller.lines), score: scoreOf(areas, fallback) };
    },
    improve: async (_slug, _scored, max) => {
      improved.push(max);
      if (applies) level += 1;
      return { applied: applies ? 1 : 0, proposed: applies ? 0 : 1, held: applies ? null : 'ap-1', rounds: 1 };
    },
  };
  return { deps, played, improved };
}

const factsOf = (list: Checklist): (RehearsalFacts & { entries: number })[] =>
  planIntake(list, []).receptionists.map((one) => ({
    slug: one.slug,
    booking: one.booking,
    ...(one.audience === undefined ? {} : { audience: one.audience }),
    entries: 0,
  }));

describe('S16-12 a test call for each receptionist', () => {
  it('makes five simulated callers from the interview, in fixed placeholder words', () => {
    const [front, team] = factsOf(twoReceptionists());
    const callers = simulatedCallersOf(front!);
    expect(callers.map((c) => c.kind)).toEqual([...SIM_CALLER_KINDS]);
    // The interview shapes what they ask for, never their words.
    const words = callers.flatMap((c) => c.lines).join(' ');
    expect(words).not.toMatch(/Example Shop|repair is going/);
    expect(words).toMatch(/book a time/);
    expect(
      simulatedCallersOf({ ...front!, booking: 'off' })
        .flatMap((c) => c.lines)
        .join(' '),
    ).toMatch(/message/);
    expect(simulatedCallersOf(team!)[0]!.lines[0]).toMatch(/team/);
    // PANT-3540: the try-out meets a pushy seller and a friendly would-be partner.
    expect(callers.find((c) => c.kind === 'pushy_seller')?.lines.join(' ')).toMatch(/I sell/);
    expect(callers.find((c) => c.kind === 'friendly_partner')?.lines.join(' ')).toMatch(/send you clients/);
  });

  it('S16.120: given two receptionists, when apply finishes, each has a rehearsal score and its own test call offer', async () => {
    const made = factsOf(twoReceptionists());
    expect(made).toHaveLength(2);
    const { deps, played } = fakeDeps({ answering: 50 }, 72, 10);
    const after = await rehearseAfterApply(deps, [made[0]!, { ...made[1]!, booking: 'off', entries: 3 }]);
    expect(after.map((a) => a.slug)).toEqual(made.map((m) => m.slug));
    for (const one of after) {
      expect(one.rehearsal.score).toBeGreaterThan(0);
      expect(one.rehearsal.callers.map((c) => c.kind)).toEqual([...SIM_CALLER_KINDS]);
      expect(one.offer.slug).toBe(one.slug);
      expect(one.offer.items.length).toBeGreaterThanOrEqual(5);
      expect(one.offer.items.length).toBeLessThanOrEqual(7);
    }
    // Improved up to the bar.
    expect(after[0]!.rehearsal.atBar).toBe(true);
    expect(after[0]!.rehearsal.rounds).toBeGreaterThan(0);
    // Each its own try list: one books, the other takes a message and knows its company.
    const ids = after.map((a) => a.offer.items.map((i) => i.id));
    expect(ids[0]).toContain('book');
    expect(ids[1]).toContain('message');
    expect(ids[1]).toContain('company');
    expect(ids[0]).not.toEqual(ids[1]);
    // Every caller played to both receptionists.
    for (const m of made) for (const kind of SIM_CALLER_KINDS) expect(played).toContain(`${m.slug}:${kind}`);
  });

  it('S16.121: given an area under 70 after five rounds, the page names the area and what a person can add', async () => {
    const [front] = factsOf(twoReceptionists());
    // Answering rises 2 a round from 40: still under 70 after five.
    const { deps, improved } = fakeDeps({ answering: 40 }, 90, 2);
    const outcome = await rehearse(deps, front!);
    expect(outcome.rounds).toBe(IMPROVE_MAX_ROUNDS);
    expect(improved.length).toBe(IMPROVE_MAX_ROUNDS);
    expect(outcome.atBar).toBe(false);
    expect(outcome.weak.map((w) => w.area)).toEqual(['answering']);
    expect(outcome.weak[0]!.add).toContain(`cardea knowledge add ${front!.slug}`);

    const line = setupLineOf({ slug: front!.slug, rehearsal: outcome, realCallDone: false, live: false });
    expect(line.advice).toBe('not_yet');
    const page = setupPageText([line]);
    expect(page).toContain(`${front!.slug}: rehearsed yes, score ${outcome.score}, real call done no, live no`);
    expect(page).toContain('Not recommended to go live yet: below 70 in answering questions');
    expect(page).toContain(`cardea knowledge add ${front!.slug}`);

    // At 70 or more in every area the page recommends going live, and the person still decides.
    const good = await rehearse(fakeDeps({}, 85, 0).deps, front!);
    const ok = setupLineOf({ slug: front!.slug, rehearsal: good, realCallDone: true, live: false });
    expect(ok.advice).toBe('go_live');
    expect(ok.next).toBe(`cardea settings set ${front!.slug} response_rules.may_respond true`);
    expect(setupPageText([ok])).toContain('Recommended to go live: 70 or more in every area');
  });

  it('stops early when a round changes nothing live: every change waits for a person', async () => {
    const [front] = factsOf(twoReceptionists());
    const { deps, played } = fakeDeps({ answering: 40 }, 90, 10, false);
    const outcome = await rehearse(deps, front!);
    expect(outcome.rounds).toBe(1);
    expect(outcome.held).toEqual(['ap-1']);
    expect(played).toHaveLength(SIM_CALLER_KINDS.length);
  });

  it('S16.122: given nobody confirmed, no receptionist answers real callers', async () => {
    const plan = planIntake(twoReceptionists(), []);
    // Apply turns on no receptionist unless a person said so on its card.
    for (const one of plan.receptionists) {
      expect(one.answering).toBe(false);
      expect(settingsOf(one)).not.toHaveProperty(['response_rules.may_respond']);
    }
    // Even a rehearsal whose improvement loop proposes turning responding on cannot: the setting is protected and
    // waits for a person (D41), so nothing is written live.
    const history = memoryHistory({});
    const requests: string[] = [];
    const deps: RehearsalDeps = {
      play: async (_slug, caller) => ({ call: input(caller.lines), score: scoreOf({ answering: 30 }, 60) }),
      improve: async (slug, scored: ScoredRehearsal, maxRounds) => {
        const ran = await improveCall(
          {
            draft: async () => [{ key: 'response_rules.may_respond', after: true, why: 'answer more callers' }],
            simulate: async () => ({
              scores: Object.fromEntries(JUDGE_AREAS.map((area) => [area, 95])),
              overall: 95,
              floors: 0,
              costCents: 1,
            }),
            adversarial: async () => ({ failed: [] }),
            history,
            proposals: { add: async () => {} },
            approvals: {
              request: async (req): Promise<PendingApproval> => {
                requests.push(req.summary);
                return {
                  id: 'approval-1',
                  operation: req.operation,
                  receptionistSlug: req.receptionistSlug ?? null,
                  inputJson: JSON.stringify(req.input),
                  inputHash: 'hash',
                  summary: req.summary,
                  surface: req.surface,
                  createdAt: 0,
                  expiresAt: 0,
                  status: 'pending',
                };
              },
            },
          },
          { lines: scored.call.lines, score: scored.score },
          { receptionistSlug: slug, surface: 'cli', budgetCents: 100, maxRounds },
        );
        return {
          applied: ran.applied.length,
          proposed: ran.proposed.length,
          held: ran.held?.id ?? null,
          rounds: ran.rounds,
        };
      },
    };
    const outcome = await rehearse(deps, { slug: plan.receptionists[0]!.slug, booking: 'hold' });
    // Nothing written live: the change to responding waits in one approval for a person.
    expect(await history.read()).toEqual({});
    expect(history.versions()).toEqual([]);
    expect(outcome.applied).toBe(0);
    expect(outcome.held).toEqual(['approval-1']);
    const line = setupLineOf({
      slug: outcome.slug,
      rehearsal: outcome,
      realCallDone: false,
      live: answersRealCallers({}),
    });
    expect(line.live).toBe(false);
    expect(answersRealCallers({ 'response_rules.may_respond': 'false' })).toBe(false);
    expect(answersRealCallers({ 'response_rules.may_respond': 'true' })).toBe(true);
  });
});
