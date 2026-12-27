// Candidates (s23-candidates, S23.10 to S23.13): only changes the improvement loop kept, that are still live and that
// held over later scored calls, and only a person's own review that disagrees with the judge, may be restated as a
// lesson. Persona and knowledge keys never are. Invented values only.
import { describe, expect, it } from 'vitest';
import {
  type CandidateInput,
  type CandidateVersion,
  findCandidates,
  HELD_CALLS_MIN,
  NEVER_CANDIDATE_KEYS,
  REVIEW_GAP,
  type ScoredCall,
} from '../../src/share/candidates.js';

const NOTE = 'Keep each reply to one short sentence.';
const OTHER = 'Name the next step before asking anything.';

const version = (over: Partial<CandidateVersion> = {}): CandidateVersion => ({
  id: 'v1',
  callId: 'call-0',
  createdAt: '2026-12-01T10:00:00.000Z',
  undoneAt: null,
  before: { 'improve.style_notes': [NOTE] },
  after: { 'improve.style_notes': [NOTE, OTHER] },
  kept: { area: 'moving_on', from: 52, to: 66 },
  ...over,
});

/** `n` calls started after the version, each scoring moving_on at `score`. */
const later = (n: number, score = 60, from = 1): ScoredCall[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `call-${from + i}`,
    startedAt: `2026-12-0${2 + Math.floor(i / 9)}T1${i % 9}:00:00.000Z`,
    areas: { moving_on: score, manner: 80 },
  }));

const input = (over: Partial<CandidateInput> = {}): CandidateInput => ({
  versions: [version()],
  live: { 'improve.style_notes': [NOTE, OTHER] },
  scored: later(HELD_CALLS_MIN),
  reviews: [],
  calls: new Set(['call-0']),
  ...over,
});

describe('s23-candidates: changes the loop kept', () => {
  it('S23.10: a kept, live style note that held over 5 later calls is a style_note candidate with what it added', () => {
    const result = findCandidates(input());
    expect(result.candidates).toEqual([
      {
        kind: 'style_note',
        version: 'v1',
        area: 'moving_on',
        score_before: 52,
        score_after: 66,
        held_calls: 5,
        adversarial_passed: true,
        notes: [OTHER],
      },
    ]);
    expect(result.dropped).toEqual([]);
  });

  it('S23.10: a kept question order gives a question_pattern candidate with the order before and after', () => {
    const result = findCandidates(
      input({
        versions: [
          version({
            before: { 'improve.question_order': ['budget', 'purpose'] },
            after: { 'improve.question_order': ['purpose', 'budget'] },
          }),
        ],
        live: { 'improve.question_order': ['purpose', 'budget'] },
        scored: later(7, 70),
      }),
    );
    expect(result.candidates).toEqual([
      {
        kind: 'question_pattern',
        version: 'v1',
        area: 'moving_on',
        score_before: 52,
        score_after: 66,
        held_calls: 7,
        adversarial_passed: true,
        order_before: ['budget', 'purpose'],
        order_after: ['purpose', 'budget'],
      },
    ]);
  });

  it('S23.11: persona and knowledge keys are never candidates, whatever their scores', () => {
    expect(NEVER_CANDIDATE_KEYS).toEqual([
      'persona.examples',
      'persona.offers',
      'persona.purpose',
      'persona.department',
      'improve.knowledge_drafts',
    ]);
    for (const key of [...NEVER_CANDIDATE_KEYS, 'response_rules.may_respond']) {
      const value = key === 'persona.purpose' || key === 'persona.department' ? 'Take messages.' : [OTHER];
      const result = findCandidates(
        input({
          versions: [
            version({
              before: { [key]: undefined },
              after: { [key]: value },
              kept: { area: 'answering', from: 10, to: 90 },
            }),
          ],
          live: { [key]: value },
          scored: later(20, 95),
        }),
      );
      expect(result.candidates).toEqual([]);
      expect(result.dropped).toEqual([{ version: 'v1', key, why: 'never_candidate_key' }]);
    }
  });

  it('S23.12: undone, replaced, not kept, erased, too few calls, a fall and only removals are no candidates', () => {
    const why = (over: Partial<CandidateInput>) => findCandidates(input(over)).dropped.map((d) => d.why);

    expect(why({ versions: [version({ undoneAt: '2026-12-03T00:00:00.000Z' })] })).toEqual(['undone']);
    expect(why({ live: { 'improve.style_notes': [OTHER] } })).toEqual(['replaced']);
    expect(why({ versions: [version({ kept: undefined })] })).toEqual(['not_kept']);
    expect(why({ calls: new Set() })).toEqual(['call_erased']);
    expect(why({ scored: later(HELD_CALLS_MIN - 1) })).toEqual(['too_few_calls']);
    expect(why({ scored: [...later(6), ...later(1, 51, 50)] })).toEqual(['area_fell']);
    expect(
      why({
        versions: [
          version({ before: { 'improve.style_notes': [NOTE, OTHER] }, after: { 'improve.style_notes': [NOTE] } }),
        ],
        live: { 'improve.style_notes': [NOTE] },
      }),
    ).toEqual(['nothing_added']);
    // A version with no call (a person's own change through the loop's history) is not erased.
    expect(why({ versions: [version({ callId: null })], calls: new Set() })).toEqual([]);
  });

  it('S23.12: calls that started before the version, or did not score its area, are not counted', () => {
    const before: ScoredCall[] = Array.from({ length: 10 }, (_, i) => ({
      id: `old-${i}`,
      startedAt: `2026-11-2${i % 9}T10:00:00.000Z`,
      areas: { moving_on: 10 },
    }));
    const unscored: ScoredCall[] = later(10, 0, 30).map((c) => ({ ...c, areas: { manner: 20 } }));
    const result = findCandidates(input({ scored: [...before, ...unscored, ...later(HELD_CALLS_MIN)] }));
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]).toMatchObject({ held_calls: HELD_CALLS_MIN });

    expect(findCandidates(input({ scored: [...before, ...unscored] })).dropped).toEqual([
      { version: 'v1', key: 'improve.style_notes', why: 'too_few_calls' },
    ]);
  });

  it('S23.12: the dropped list holds ids and reasons only, never a value', () => {
    const result = findCandidates(
      input({
        versions: [
          version({ id: 'v1', before: {}, after: { 'persona.offers': [{ kind: 'message', text: OTHER }] } }),
          version({ id: 'v2', undoneAt: '2026-12-03T00:00:00.000Z' }),
        ],
      }),
    );
    expect(result.dropped).toHaveLength(2);
    expect(JSON.stringify(result.dropped)).not.toContain(OTHER);
    expect(JSON.stringify(result.dropped)).not.toContain(NOTE);
  });
});

describe("s23-candidates: a person's own review", () => {
  const reviewed = (person: Record<string, number>, judge: Record<string, number>) =>
    input({
      versions: [],
      reviews: [{ callId: 'call-9', person, judge }],
    });

  it('S23.13: a person 20 or more above the judge gives too_harsh, 20 or more below too_lenient', () => {
    expect(REVIEW_GAP).toBe(20);
    expect(findCandidates(reviewed({ ending: 80, manner: 40 }, { ending: 60, manner: 75 })).candidates).toEqual([
      {
        kind: 'scoring_correction',
        call: 'call-9',
        area: 'ending',
        judge_score: 60,
        person_score: 80,
        direction: 'too_harsh',
      },
      {
        kind: 'scoring_correction',
        call: 'call-9',
        area: 'manner',
        judge_score: 75,
        person_score: 40,
        direction: 'too_lenient',
      },
    ]);
  });

  it('S23.13: under 20 apart, an area the judge did not score, or a call not scored gives none', () => {
    expect(findCandidates(reviewed({ ending: 79 }, { ending: 60 })).candidates).toEqual([]);
    expect(findCandidates(reviewed({ notes: 10 }, { ending: 60 })).candidates).toEqual([]);
    expect(findCandidates(reviewed({ notes: 10 }, {})).candidates).toEqual([]);
  });

  it('S23.13: a candidate holds numbers, enums and ids only', () => {
    const candidate = findCandidates(reviewed({ ending: 95 }, { ending: 30 })).candidates[0];
    expect(Object.keys(candidate ?? {}).sort()).toEqual(
      ['area', 'call', 'direction', 'judge_score', 'kind', 'person_score'].sort(),
    );
  });
});
