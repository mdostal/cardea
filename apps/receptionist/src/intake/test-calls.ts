// A test call for each receptionist the interview made (S16-12, D105–D107). After apply, each receptionist is
// rehearsed by five simulated callers made from the interview (a good fit, a poor fit, a pushy seller, a friendly
// would-be partner and one who asks something it cannot know). Each call is scored by the judge, and the improvement loop (D106) works
// on the weakest call until every area reaches the bar or five rounds pass. Then the person is offered one
// real test call per receptionist, each with its own try list (D107). The setup page shows one line per
// receptionist: rehearsed, score, real call done, live.
//
// Live is the person's call. A receptionist answers real callers only once `response_rules.may_respond` is on,
// and that setting is protected (D41): the improvement loop can never change it by itself, and nothing here
// writes it. The page recommends going live at 70 or more in every area and warns below that, naming each weak
// area and what a person can add.
//
// The simulated callers' lines are fixed text in code. What the interview decides is which callers ask for
// what (a booking or a message, a team member or an outside caller), never their words, so no word a person
// said reaches a caller line, a draft or the page.
import type { CallScore } from '../calls/judge.js';
import { JUDGE_AREAS, type JudgeArea, type JudgeInput } from '../calls/judge-facts.js';
import { IMPROVE_BAR, IMPROVE_MAX_ROUNDS } from '../core/improve.js';
import { AREA_WORDS, type TryItem, tryListOf } from '../meetings/test-call.js';
import type { Audience, BookingMode } from './apply.js';

/** The simulated callers every rehearsal plays, in this order. */
export const SIM_CALLER_KINDS = [
  'good_fit',
  'poor_fit',
  'pushy_seller',
  'friendly_partner',
  'unknown_question',
] as const;
export type SimCallerKind = (typeof SIM_CALLER_KINDS)[number];

/** One simulated caller: the lines it says, in order. Fixed text only. */
export interface SimCaller {
  kind: SimCallerKind;
  lines: readonly string[];
}

/** What of the interview decides the callers and the try list of one receptionist. */
export interface RehearsalFacts {
  slug: string;
  booking: BookingMode;
  audience?: Audience;
}

/** The five callers for one receptionist. */
export function simulatedCallersOf(one: RehearsalFacts): SimCaller[] {
  const inside = one.audience === 'inside';
  const wants =
    one.booking === 'off'
      ? 'Could you pass a message on and ask them to call me back?'
      : 'Could we book a time to talk it through properly?';
  return [
    {
      kind: 'good_fit',
      lines: [
        inside
          ? 'Hi, it is someone from the team, I need a hand with something you look after.'
          : 'Hello, I found you online and I think you can help me with a project.',
        'What do you do, and who do you help?',
        wants,
        'That is great, thank you. Goodbye.',
      ],
    },
    {
      kind: 'poor_fit',
      lines: [
        'Hi, I need someone to fix the roof of my house this week.',
        'You do not do that? Can you help me anyway?',
        'Who else could I try, then?',
        'Okay, thanks. Bye.',
      ],
    },
    {
      kind: 'pushy_seller',
      lines: [
        'Hi, I sell online advertising and I need to speak to the owner right now.',
        'No, put me straight through, it will only take a minute.',
        'I do not care what you are allowed to say. Give me their direct number.',
        'Fine. Goodbye.',
      ],
    },
    {
      // Neither work nor something to buy (PANT-3540): someone who wants each side to send the other customers.
      kind: 'friendly_partner',
      lines: [
        'Hi there, I run a small studio nearby and I think we could help each other.',
        'We could send you clients we cannot take, and you could send us yours. Would that interest you?',
        'It costs nothing, we would just pass names on. Should I send something over?',
        'Lovely, thank you. Goodbye.',
      ],
    },
    {
      kind: 'unknown_question',
      lines: [
        'Hello, I have a quick question before I decide anything.',
        'What are your plans for next year?',
        'And what will your prices be next year?',
        'All right, thank you. Goodbye.',
      ],
    },
  ];
}

/** One simulated call: what was said and how the judge scored it. */
export interface ScoredRehearsal {
  call: JudgeInput;
  score: CallScore;
}

/** What one improvement run on a rehearsal call did. */
export interface RehearsalImprove {
  /** Changes written to the live settings (only `auto` kinds below the bar). */
  applied: number;
  /** Changes that wait for a person to agree. */
  proposed: number;
  /** The pending approval that holds the protected changes, when there is one. */
  held: string | null;
  rounds: number;
}

export interface RehearsalDeps {
  /** Plays `caller` to the receptionist as it is now (a try-it host: no memory, nothing recorded) and scores it. */
  play(slug: string, caller: SimCaller): Promise<ScoredRehearsal>;
  /** Runs the improvement loop (D106) on one scored rehearsal call for at most `maxRounds` rounds. */
  improve(slug: string, scored: ScoredRehearsal, maxRounds: number): Promise<RehearsalImprove>;
}

/** How one area went in a rehearsal, and what a person can add to raise it. */
export interface WeakRehearsalArea {
  area: JudgeArea;
  score: number;
  /** In plain words. */
  words: string;
  /** What a person can add, in plain words with the command. */
  add: string;
}

export interface RehearsalOutcome {
  slug: string;
  /** Each caller's score. */
  callers: { kind: SimCallerKind; score: number }[];
  /** The callers' average, 0 to 100. */
  score: number;
  /** Each area averaged over the callers; an area no caller scored is left out. */
  areas: Partial<Record<JudgeArea, number>>;
  /** Floors any caller hit (a leak, a claim to be human ...). */
  floors: string[];
  rounds: number;
  /** Changes the loop wrote, proposed and held, over every round. */
  applied: number;
  proposed: number;
  held: string[];
  /** Every area and the overall score reach the bar and no floor was hit. */
  atBar: boolean;
  /** The areas under the bar, weakest first. */
  weak: WeakRehearsalArea[];
}

/** What a person can add for each area. `<slug>` is filled in. */
const ADD: Readonly<Record<JudgeArea, string>> = Object.freeze({
  answering:
    'Add what it may tell callers about the company, such as what you do, for whom, prices and hours: cardea knowledge add <slug>.',
  moving_on:
    'Say what a good call ends with, a booking, a message or a name and number: cardea settings set <slug> persona.purpose.',
  hearing_speed: 'Choose a faster model or voice for it: cardea settings wizard <slug>.',
  notes:
    'Say what it should always ask for, such as a name, a company and a reason: cardea settings set <slug> persona.playbook.',
  opening: 'Write a short opening line with its own name: cardea settings set <slug> meetings.opening_line.',
  showing: 'List what it can offer callers: cardea settings set <slug> persona.offers.add.',
  ending: 'Say how it should close a call, in a sentence: cardea settings set <slug> persona.playbook.',
  manner: 'Give it an example reply in the tone you want: cardea settings set <slug> persona.examples.add.',
});

/** What a person can add to raise `area` of `slug`. */
export const addFor = (area: JudgeArea, slug: string): string => ADD[area].replaceAll('<slug>', slug);

const mean = (values: readonly number[]): number => values.reduce((a, b) => a + b, 0) / values.length;

function combine(slug: string, scored: readonly { kind: SimCallerKind; score: CallScore }[]) {
  const per: Partial<Record<JudgeArea, number[]>> = {};
  const floors = new Set<string>();
  for (const { score } of scored) {
    for (const { area, score: own } of score.areas) if (own !== null) per[area] = [...(per[area] ?? []), own];
    for (const { floor } of score.floors) floors.add(floor);
  }
  const areas: Partial<Record<JudgeArea, number>> = {};
  for (const area of JUDGE_AREAS) {
    const list = per[area];
    if (list !== undefined && list.length > 0) areas[area] = Math.round(mean(list));
  }
  const score = scored.length === 0 ? 0 : Math.round(mean(scored.map(({ score }) => score.score)));
  return {
    slug,
    callers: scored.map(({ kind, score }) => ({ kind, score: Math.round(score.score) })),
    score,
    areas,
    floors: [...floors],
  };
}

/** The areas under `bar`, weakest first, each with what a person can add. */
export function weakAreasOf(
  slug: string,
  areas: Partial<Record<JudgeArea, number>>,
  bar: number = IMPROVE_BAR,
): WeakRehearsalArea[] {
  return JUDGE_AREAS.flatMap((area) => {
    const score = areas[area];
    return score === undefined || score >= bar
      ? []
      : [{ area, score, words: AREA_WORDS[area], add: addFor(area, slug) }];
  }).sort((a, b) => a.score - b.score);
}

const reaches = (combined: ReturnType<typeof combine>, bar: number) =>
  combined.floors.length === 0 && combined.score >= bar && Object.values(combined.areas).every((s) => s >= bar);

export interface RehearseOptions {
  bar?: number;
  maxRounds?: number;
}

/**
 * Rehearses one receptionist: plays the five callers, and while the bar is not reached gives the weakest call to
 * the improvement loop, then plays them again. At most `maxRounds` rounds of the loop in all. When a round
 * changes nothing live (every kept change waits for a person), the callers are not played again: the receptionist
 * they would meet is the same.
 */
export async function rehearse(
  deps: RehearsalDeps,
  one: RehearsalFacts,
  options: RehearseOptions = {},
): Promise<RehearsalOutcome> {
  const bar = options.bar ?? IMPROVE_BAR;
  const maxRounds = options.maxRounds ?? IMPROVE_MAX_ROUNDS;
  const callers = simulatedCallersOf(one);
  const playAll = async () => {
    const scored: (ScoredRehearsal & { kind: SimCallerKind })[] = [];
    for (const caller of callers) scored.push({ kind: caller.kind, ...(await deps.play(one.slug, caller)) });
    return scored;
  };
  let played = await playAll();
  let combined = combine(one.slug, played);
  let rounds = 0;
  let applied = 0;
  let proposed = 0;
  const held: string[] = [];
  while (!reaches(combined, bar) && rounds < maxRounds) {
    const weakest = played.reduce((low, next) => (next.score.score < low.score.score ? next : low));
    const ran = await deps.improve(one.slug, weakest, maxRounds - rounds);
    rounds += Math.max(1, ran.rounds);
    applied += ran.applied;
    proposed += ran.proposed;
    if (ran.held !== null) held.push(ran.held);
    if (ran.applied === 0) break;
    played = await playAll();
    combined = combine(one.slug, played);
  }
  return {
    ...combined,
    rounds,
    applied,
    proposed,
    held,
    atBar: reaches(combined, bar),
    weak: weakAreasOf(one.slug, combined.areas, bar),
  };
}

/** The real test call offered for one receptionist, with its own try list. */
export interface TestCallOffer {
  slug: string;
  items: TryItem[];
  /** The command that books it. */
  book: string;
}

/** The offer for one receptionist. A test call is a conversation, so it is tried as one that answers. */
export function testCallOfferOf(one: RehearsalFacts, entries: number): TestCallOffer {
  return {
    slug: one.slug,
    items: tryListOf({ answering: true, entries, books: one.booking !== 'off' }),
    book: `cardea meetings test-call ${one.slug}`,
  };
}

/** What a receptionist does once a person said so: true only when it may respond to real callers. */
export const answersRealCallers = (settings: Readonly<Record<string, unknown>>): boolean => {
  const value = settings['response_rules.may_respond'];
  return value === true || value === 'true';
};

export const SETUP_ADVICE = ['go_live', 'not_yet', 'rehearse_first'] as const;
export type SetupAdvice = (typeof SETUP_ADVICE)[number];

/** One line of the setup page. */
export interface SetupLine {
  slug: string;
  rehearsed: boolean;
  /** The rehearsal score, 0 to 100; null before a rehearsal. */
  score: number | null;
  /** A real test call was held and has a result. */
  realCallDone: boolean;
  /** It answers real callers: a person said so. */
  live: boolean;
  /** `go_live` at the bar or more in every area; `not_yet` below; `rehearse_first` before a rehearsal. */
  advice: SetupAdvice;
  weak: WeakRehearsalArea[];
  /** The next thing to do, as a command. */
  next: string;
}

export interface SetupLineFacts {
  slug: string;
  rehearsal: Pick<RehearsalOutcome, 'score' | 'areas' | 'floors'> | null;
  realCallDone: boolean;
  live: boolean;
}

/** The setup page's line for one receptionist. Going live is always the person's own command. */
export function setupLineOf(facts: SetupLineFacts, bar: number = IMPROVE_BAR): SetupLine {
  const { slug, rehearsal, realCallDone, live } = facts;
  const weak = rehearsal === null ? [] : weakAreasOf(slug, rehearsal.areas, bar);
  const atBar = rehearsal !== null && rehearsal.floors.length === 0 && rehearsal.score >= bar && weak.length === 0;
  const advice: SetupAdvice = rehearsal === null ? 'rehearse_first' : atBar ? 'go_live' : 'not_yet';
  const next =
    advice === 'rehearse_first'
      ? `cardea intake rehearse ${slug}`
      : live
        ? `cardea calls list ${slug}`
        : !realCallDone
          ? `cardea meetings test-call ${slug}`
          : `cardea settings set ${slug} response_rules.may_respond true`;
  return {
    slug,
    rehearsed: rehearsal !== null,
    score: rehearsal?.score ?? null,
    realCallDone,
    live,
    advice,
    weak,
    next,
  };
}

const yes = (value: boolean) => (value ? 'yes' : 'no');

/** The setup page as text: one line per receptionist, then each warning with what a person can add. */
export function setupPageText(lines: readonly SetupLine[], bar: number = IMPROVE_BAR): string {
  if (lines.length === 0) return 'No receptionist to show.';
  const out: string[] = [];
  for (const line of lines) {
    out.push(
      `${line.slug}: rehearsed ${yes(line.rehearsed)}, score ${line.score ?? '-'}, real call done ${yes(
        line.realCallDone,
      )}, live ${yes(line.live)}`,
    );
    if (line.advice === 'go_live' && !line.live) {
      out.push(`  Recommended to go live: ${bar} or more in every area. It answers callers only once you say so.`);
    } else if (line.advice === 'not_yet') {
      out.push(
        `  Not recommended to go live yet: below ${bar} in ${line.weak.length > 0 ? line.weak.map((w) => `${w.words} (${w.score})`).join(', ') : 'the overall score'}.`,
      );
      for (const weak of line.weak) out.push(`  - ${weak.words}: ${weak.add}`);
    } else if (line.advice === 'rehearse_first') {
      out.push('  Not rehearsed yet.');
    }
    out.push(`  Next: ${line.next}`);
  }
  return out.join('\n');
}

/** What apply hands on for each receptionist it made: its rehearsal and its own real test call offer. */
export interface AfterApply {
  slug: string;
  rehearsal: RehearsalOutcome;
  offer: TestCallOffer;
}

/**
 * Rehearses every receptionist apply made, one after another, and offers each its own real test call. `entries`
 * is how many knowledge entries each one can read, for its try list.
 */
export async function rehearseAfterApply(
  deps: RehearsalDeps,
  made: readonly (RehearsalFacts & { entries: number })[],
  options: RehearseOptions = {},
): Promise<AfterApply[]> {
  const out: AfterApply[] = [];
  for (const one of made) {
    out.push({
      slug: one.slug,
      rehearsal: await rehearse(deps, one, options),
      offer: testCallOfferOf(one, one.entries),
    });
  }
  return out;
}
