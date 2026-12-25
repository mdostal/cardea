// S23.20 to S23.25 (s23-restate): the judge model drafts only the wording of a lesson; code fills every other field
// from the candidate, and the checker with the install's index decides whether it may leave. Every name, number and
// line here is invented.
import { describe, expect, it } from 'vitest';
import type { Candidate } from '../../src/share/candidates.js';
import type { ShareCheckContext } from '../../src/share/lesson-check.js';
import { PrivateIndexBuilder } from '../../src/share/private-index.js';
import {
  type RestateAnswer,
  type RestateOptions,
  type RestateRequest,
  type Restater,
  restateCandidates,
} from '../../src/share/restate.js';
import { loadScanRules } from '../../src/share/rule-table.js';

const builder = new PrivateIndexBuilder();
builder.addValue('Halvorsen');
builder.addValue('Quillfeather Roofing');
builder.addValue('+44 20 7946 0123');
builder.addValue('I need the gutters looked at before the storm next week');
const check: ShareCheckContext = { scanRules: loadScanRules(), privateIndex: { ok: true, index: builder.build() } };

const options: RestateOptions = {
  check,
  budgetCents: 100,
  cardeaVersion: '0.4.0',
  rulesVersion: 'cardea-screening-rules/9',
  questions: { name: 'May I have your name?', reason: 'What is the call about?' },
};

const STYLE: Candidate = {
  kind: 'style_note',
  version: 'v_style',
  area: 'manner',
  score_before: 48,
  score_after: 66,
  held_calls: 7,
  adversarial_passed: true,
  notes: ['Keep each reply to one short sentence.', 'Name the next step before asking anything.'],
};

const QUESTION: Candidate = {
  kind: 'question_pattern',
  version: 'v_question',
  area: 'moving_on',
  score_before: 40,
  score_after: 61,
  held_calls: 5,
  adversarial_passed: true,
  order_before: ['name', 'reason'],
  order_after: ['reason', 'name'],
};

const REVIEW = (area: Candidate['area'], direction: 'too_harsh' | 'too_lenient'): Candidate => ({
  kind: 'scoring_correction',
  call: `call_${area}`,
  area,
  judge_score: direction === 'too_harsh' ? 50 : 90,
  person_score: direction === 'too_harsh' ? 80 : 60,
  direction,
});

const GENERAL = 'Say the next step in one sentence, then let the caller answer.';

/** A restater that answers `answer(request)` and costs `cost` cents a call, recording what it was told. */
function fake(answer: (request: RestateRequest) => RestateAnswer | Error = () => ({ text: GENERAL }), cost = 1) {
  const requests: RestateRequest[] = [];
  const restater: Restater = {
    async restate(request) {
      requests.push(structuredClone(request));
      const value = answer(request);
      if (value instanceof Error) throw value;
      return { answer: value, costCents: cost };
    },
  };
  return { restater, requests };
}

describe('style notes (S23.20)', () => {
  it('asks once per added note, telling only that note, the area and the two scores', async () => {
    const { restater, requests } = fake();
    await restateCandidates(restater, [STYLE], options);
    expect(requests).toEqual([
      {
        kind: 'style_note',
        area: 'manner',
        score_before: 48,
        score_after: 66,
        note: STYLE.kind === 'style_note' ? STYLE.notes[0] : '',
      },
      {
        kind: 'style_note',
        area: 'manner',
        score_before: 48,
        score_after: 66,
        note: STYLE.kind === 'style_note' ? STYLE.notes[1] : '',
      },
    ]);
  });

  it('takes every field but the text from the candidate and code, whatever else the model answers', async () => {
    const { restater } = fake(
      () =>
        ({
          text: `  ${GENERAL}  `,
          area: 'opening',
          score_after: 100,
          held_calls: 999,
          kind: 'rule_wording',
          cardea_version: '9.9.9',
        }) as unknown as RestateAnswer,
    );
    const result = await restateCandidates(restater, [STYLE], options);
    expect(result.refused).toEqual([]);
    expect(result.lessons).toHaveLength(2);
    expect(result.lessons[0]).toEqual({
      from: 'v_style',
      lesson: {
        kind: 'style_note',
        language: 'en',
        area: 'manner',
        score_before: 48,
        score_after: 66,
        held_calls: 7,
        adversarial_passed: true,
        cardea_version: '0.4.0',
        rules_version: 'cardea-screening-rules/9',
        text: GENERAL,
      },
    });
    expect(result.stopped).toBe('done');
    expect(result.spentCents).toBe(2);
  });
});

describe('question patterns (S23.21)', () => {
  it('tells the question wordings in the order before and after, and takes the kind and text', async () => {
    const { restater, requests } = fake(() => ({
      question: 'purpose',
      text: 'Ask what the call is about before asking who is calling.',
    }));
    const result = await restateCandidates(restater, [QUESTION], options);
    expect(requests).toEqual([
      {
        kind: 'question_pattern',
        area: 'moving_on',
        score_before: 40,
        score_after: 61,
        order_before: ['May I have your name?', 'What is the call about?'],
        order_after: ['What is the call about?', 'May I have your name?'],
      },
    ]);
    expect(result.lessons).toEqual([
      {
        from: 'v_question',
        lesson: expect.objectContaining({
          kind: 'question_pattern',
          question: 'purpose',
          area: 'moving_on',
          held_calls: 5,
          text: 'Ask what the call is about before asking who is calling.',
        }),
      },
    ]);
  });

  it('gives a question id with no wording as it is', async () => {
    const { restater, requests } = fake(() => ({ question: 'who', text: GENERAL }));
    await restateCandidates(restater, [QUESTION], { ...options, questions: {} });
    expect(requests[0]).toMatchObject({ order_before: ['name', 'reason'], order_after: ['reason', 'name'] });
  });

  it('refuses an answer without a question kind or with one outside the five, by the record', async () => {
    for (const question of [undefined, 'pricing']) {
      const { restater } = fake(() => ({ text: GENERAL, ...(question === undefined ? {} : { question }) }));
      const result = await restateCandidates(restater, [QUESTION], options);
      expect(result.lessons).toEqual([]);
      expect(result.refused).toEqual([
        {
          from: 'v_question',
          kind: 'question_pattern',
          refused: [expect.objectContaining({ layer: 'record', field: 'question' })],
        },
      ]);
    }
  });
});

describe('scoring corrections (S23.22)', () => {
  it('asks no model and points a direction at the measure its area reads', async () => {
    const { restater, requests } = fake();
    const result = await restateCandidates(
      restater,
      [
        REVIEW('ending', 'too_harsh'),
        REVIEW('answering', 'too_lenient'),
        REVIEW('showing', 'too_harsh'),
        REVIEW('moving_on', 'too_harsh'),
      ],
      options,
    );
    expect(requests).toEqual([]);
    expect(result.spentCents).toBe(0);
    expect(
      result.lessons.map(
        ({ lesson }) => lesson.kind === 'scoring_correction' && [lesson.area, lesson.measure, lesson.direction],
      ),
    ).toEqual([
      ['ending', 'GOODBYE', 'too_harsh'],
      ['answering', 'NO_ANSWER', 'too_lenient'],
      ['showing', 'OFFER', 'too_harsh'],
      ['moving_on', 'READ_BACK', 'too_harsh'],
    ]);
    expect(result.lessons[1]).toEqual({
      from: 'call_answering',
      lesson: {
        kind: 'scoring_correction',
        language: 'en',
        area: 'answering',
        score_before: 90,
        score_after: 60,
        held_calls: 0,
        adversarial_passed: false,
        cardea_version: '0.4.0',
        rules_version: 'cardea-screening-rules/9',
        measure: 'NO_ANSWER',
        direction: 'too_lenient',
      },
    });
  });

  it('skips an area no measure reads', async () => {
    const result = await restateCandidates(
      fake().restater,
      [
        REVIEW('hearing_speed', 'too_harsh'),
        REVIEW('notes', 'too_harsh'),
        REVIEW('opening', 'too_lenient'),
        REVIEW('manner', 'too_harsh'),
      ],
      options,
    );
    expect(result.lessons).toEqual([]);
    expect(result.skipped.map((s) => [s.from, s.why])).toEqual([
      ['call_hearing_speed', 'no_measure'],
      ['call_notes', 'no_measure'],
      ['call_opening', 'no_measure'],
      ['call_manner', 'no_measure'],
    ]);
  });
});

describe('the checker decides (S23.23)', () => {
  const planted: Record<string, string> = {
    indexed_name: 'Thank the caller and say Halvorsen will call back.',
    run_other_case: 'Reply with: I NEED THE GUTTERS fixed soon.',
    indexed_number: 'Offer to forward the call to seven nine four six zero one two three.',
    host: 'Point the caller to example .com for the price list.',
    unknown_name: 'Say that Brightwater will ring back soon.',
    two_lines: 'Keep it short.\nThen stop.',
    over_cap: `${'Keep replies short and warm. '.repeat(8)}`,
  };

  it('refuses each planted answer by code, with reasons and no text', async () => {
    for (const [name, text] of Object.entries(planted)) {
      const { restater } = fake(() => ({ text }));
      const result = await restateCandidates(restater, [{ ...STYLE, notes: ['one'] } as Candidate], options);
      expect(result.lessons, name).toEqual([]);
      expect(result.refused, name).toHaveLength(1);
      expect(result.refused[0]?.refused.length, name).toBeGreaterThan(0);
      const listed = JSON.stringify([result.refused, result.skipped]);
      for (const word of text.split(/[^\p{L}\d]+/u).filter((w) => w.length > 3)) {
        expect(listed.toLowerCase(), `${name}: ${word}`).not.toContain(word.toLowerCase());
      }
    }
  });

  it('keeps the clean lessons beside a refused one', async () => {
    let n = 0;
    const { restater } = fake(() => ({ text: n++ === 0 ? (planted.indexed_name ?? '') : GENERAL }));
    const result = await restateCandidates(restater, [STYLE], options);
    expect(result.refused).toHaveLength(1);
    expect(result.lessons.map(({ lesson }) => (lesson.kind === 'style_note' ? lesson.text : ''))).toEqual([GENERAL]);
  });
});

describe('an index that could not be built (S23.24)', () => {
  it('refuses every candidate with no_index and asks no model', async () => {
    const { restater, requests } = fake();
    const result = await restateCandidates(restater, [STYLE, QUESTION, REVIEW('ending', 'too_harsh')], {
      ...options,
      check: { scanRules: loadScanRules(), privateIndex: { ok: false, reason: 'store' } },
    });
    expect(requests).toEqual([]);
    expect(result.lessons).toEqual([]);
    expect(result.refused.map((r) => [r.from, r.refused])).toEqual([
      ['v_style', [{ layer: 'private', field: 'lesson', rule: 'no_index' }]],
      ['v_question', [{ layer: 'private', field: 'lesson', rule: 'no_index' }]],
      ['call_ending', [{ layer: 'private', field: 'lesson', rule: 'no_index' }]],
    ]);
  });
});

describe('budget and failures (S23.25)', () => {
  it('starts no model call once the spend reaches the budget', async () => {
    const { restater, requests } = fake(() => ({ question: 'purpose', text: GENERAL }), 3);
    const result = await restateCandidates(restater, [STYLE, QUESTION], { ...options, budgetCents: 5 });
    expect(requests).toHaveLength(2);
    expect(result.spentCents).toBe(6);
    expect(result.stopped).toBe('budget');
    expect(result.skipped).toEqual([{ from: 'v_question', kind: 'question_pattern', why: 'budget' }]);
  });

  it('with a budget of 0 asks no model and still gives the scoring corrections', async () => {
    const { restater, requests } = fake();
    const result = await restateCandidates(restater, [STYLE, REVIEW('ending', 'too_harsh')], {
      ...options,
      budgetCents: 0,
    });
    expect(requests).toEqual([]);
    expect(result.stopped).toBe('budget');
    expect(result.skipped.map((s) => s.why)).toEqual(['budget', 'budget']);
    expect(result.lessons.map(({ lesson }) => lesson.kind)).toEqual(['scoring_correction']);
  });

  it('skips a model call that throws, without its text, and asks the next', async () => {
    let n = 0;
    const { restater, requests } = fake(() => (n++ === 0 ? new Error('provider said Halvorsen') : { text: GENERAL }));
    const result = await restateCandidates(restater, [STYLE], options);
    expect(requests).toHaveLength(2);
    expect(result.skipped).toEqual([{ from: 'v_style', kind: 'style_note', why: 'model_failed' }]);
    expect(result.lessons).toHaveLength(1);
    expect(JSON.stringify(result)).not.toContain('Halvorsen');
  });
});
