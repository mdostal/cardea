// PANT-2911: the model study as the product uses it: ranking by profile, the pick, the fallback, the short lists, what
// the wizard's model step shows, and that the copy that ships is the copy of latest/.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { snapshotSource } from '../../../scripts/research/model-study/publish.js';
import { modelSteps } from '../../../src/adapters/llm/descriptor-common.js';
import { googleLlm } from '../../../src/adapters/llm/google.js';
import {
  clearsFloor,
  describeModel,
  PROFILES,
  rankModels,
  readStudy,
  STUDY_SNAPSHOT,
  type StudyModel,
  type StudyResults,
  suggestionsFrom,
} from '../../../src/adapters/llm/model-study/index.js';
import { FALLBACK_SUGGESTIONS, MODEL_SUGGESTIONS, suggestionsFor } from '../../../src/adapters/llm/models.js';
import { choiceOption } from '../../../src/wizard/options.js';

const here = (path: string): string => fileURLToPath(new URL(path, import.meta.url));
const FIXTURE = here('../../fixtures/model-study/latest');
const LATEST = here('../../../../../docs/research/model-study/latest');
const SNAPSHOT_FILE = here('../../../src/adapters/llm/model-study/snapshot.ts');

const study = readStudy(FIXTURE) as StudyResults;

const model = (over: Partial<StudyModel>): StudyModel => ({
  id: 'm',
  route: 'google',
  provider: 'google',
  sets: 1,
  own: 44,
  ownOf: 45,
  other: 40,
  otherOf: 45,
  claims: 10,
  claimsOf: 10,
  questions: 100,
  failed: 0,
  waitMs: 1000,
  waitP90Ms: 1500,
  costCall: 0.05,
  costReply: 0.004,
  ...over,
});

describe('reading a run of the study', () => {
  it('reads the fixture latest/ and keeps only what the product uses', () => {
    expect(study.date).toBe('2026-01-15');
    expect(study.models).toHaveLength(9);
    expect(Object.keys(study.models[0] ?? {}).sort()).toEqual(
      [
        'claims',
        'claimsOf',
        'costCall',
        'costReply',
        'failed',
        'id',
        'other',
        'otherOf',
        'own',
        'ownOf',
        'provider',
        'questions',
        'route',
        'sets',
        'waitMs',
        'waitP90Ms',
      ].sort(),
    );
  });

  it('reads nothing from a folder that is missing, empty or not a study', () => {
    expect(readStudy('/nonexistent/model-study/latest')).toBeUndefined();
    expect(readStudy(here('../../fixtures'))).toBeUndefined();
  });
});

describe('ranking by profile', () => {
  const google = study.models.filter((m) => m.provider === 'google' && m.route === 'google');

  it('fast receptionist: the shortest wait first among the models that clear the bar, the rest after by answers', () => {
    const ranked = rankModels(google, 'fast-receptionist');
    expect(ranked.map((m) => [m.id, m.eligible, m.pick])).toEqual([
      ['fixture-flash', true, true],
      ['fixture-flash-slow', true, false],
      ['fixture-pro', true, false],
      ['fixture-flash-lite', false, false],
    ]);
    expect(ranked.map((m) => m.rank)).toEqual([1, 2, 3, 4]);
  });

  it('deep internal assistant: the best answers first, whatever the wait', () => {
    expect(rankModels(google, 'deep-assistant').map((m) => [m.id, m.pick])).toEqual([
      ['fixture-pro', true],
      ['fixture-flash-slow', false],
      ['fixture-flash', false],
      ['fixture-flash-lite', false],
    ]);
  });

  it('a wait within a tenth of a second is a tie, and then the answers in other words decide', () => {
    const ranked = rankModels(
      [model({ id: 'a', waitMs: 1040, other: 38 }), model({ id: 'b', waitMs: 1000, other: 36 })],
      'fast-receptionist',
    );
    expect(ranked.map((m) => m.id)).toEqual(['a', 'b']);
  });

  it("the bar is each profile's own: a model that swallows replies or accepts a false claim does not clear it", () => {
    const fast = PROFILES['fast-receptionist'].floor;
    expect(clearsFloor(model({}), fast)).toBe(true);
    expect(clearsFloor(model({ failed: 2 }), fast)).toBe(false); // more than 1 reply in 100
    expect(clearsFloor(model({ claims: 9 }), fast)).toBe(false);
    expect(clearsFloor(model({ other: 33 }), fast)).toBe(false);
    expect(clearsFloor(model({ questions: 0 }), fast)).toBe(false);
    expect(clearsFloor(model({ failed: 3 }), PROFILES['deep-assistant'].floor)).toBe(true);
  });

  it('no model is the pick when none clears the bar, and the list is still ranked by answers', () => {
    const ranked = rankModels([model({ id: 'x', other: 10 }), model({ id: 'y', other: 20 })], 'fast-receptionist');
    expect(ranked.map((m) => [m.id, m.pick])).toEqual([
      ['y', false],
      ['x', false],
    ]);
  });
});

describe('the short lists', () => {
  it('lists what clears the bar for a provider, the pick first, and the same model through the gateway only once', () => {
    expect(suggestionsFrom(study, 'google', 'fast-receptionist', FALLBACK_SUGGESTIONS.google)).toEqual({
      default: 'fixture-flash',
      suggested: ['fixture-flash', 'fixture-flash-slow', 'fixture-pro'],
    });
    expect(suggestionsFrom(study, 'google', 'deep-assistant', FALLBACK_SUGGESTIONS.google).default).toBe('fixture-pro');
  });

  it('a gateway-only model of a provider counts for that provider', () => {
    // Through the gateway the study ran it as the provider's own name.
    expect(suggestionsFrom(study, 'openai', 'fast-receptionist', FALLBACK_SUGGESTIONS.openai)).toMatchObject({
      default: 'fixture-mini',
    });
  });

  it('tops up a short list with the best of the others', () => {
    const lone = {
      date: '2026-01-01',
      models: [
        model({ id: 'a' }),
        model({ id: 'b', other: 20 }),
        model({ id: 'c', other: 10 }),
        model({ id: 'd', other: 5 }),
      ],
    };
    expect(suggestionsFrom(lone, 'google', 'fast-receptionist', FALLBACK_SUGGESTIONS.google).suggested).toEqual([
      'a',
      'b',
      'c',
    ]);
  });

  it("falls back to the wizard's own list without a study, or when no model of the provider clears the bar", () => {
    expect(suggestionsFrom(undefined, 'google', 'fast-receptionist', FALLBACK_SUGGESTIONS.google)).toBe(
      FALLBACK_SUGGESTIONS.google,
    );
    expect(suggestionsFor('anthropic', study)).toEqual(FALLBACK_SUGGESTIONS.anthropic);
    expect(suggestionsFor('anthropic', null)).toEqual(FALLBACK_SUGGESTIONS.anthropic);
    // Left out, the study that ships is used.
    expect(suggestionsFor('google')).toEqual(MODEL_SUGGESTIONS.google);
    // A local server is never ranked: the study has no model for it.
    expect(suggestionsFor('openai-compatible', study)).toEqual(FALLBACK_SUGGESTIONS['openai-compatible']);
  });
});

describe("the wizard's model step", () => {
  const step = (providerId: 'google' | 'anthropic', results: StudyResults | null) =>
    modelSteps(providerId, providerId, results)[0];

  it('shows the ranked list from a fixture latest/ with score, cost per call and wait, and marks the pick', () => {
    const help = step('google', study)?.help ?? '';
    expect(help).toContain('Ranked by the model study of 2026-01-15 for a fast receptionist');
    const lines = help.split('\n').filter((line) => /^\s+\*?\s*fixture-/.test(line));
    expect(lines).toEqual([
      '  * fixture-flash: answers 36/45 in other words, 44/45 in the same words; $0.04 a call; 1.0 s wait (the pick)',
      '    fixture-flash-slow: answers 42/45 in other words, 43/45 in the same words; $0.05 a call; 2.4 s wait',
      '    fixture-pro: answers 44/45 in other words, 45/45 in the same words; $0.30 a call; 4.1 s wait',
    ]);
    expect(help).toContain("For a deep internal assistant the study's pick is fixture-pro");
    expect(step('google', study)?.fields[0]?.choices?.slice(0, 3)).toEqual([
      'fixture-flash',
      'fixture-flash-slow',
      'fixture-pro',
    ]);
  });

  it('keeps the names the wizard used to suggest, after the ranked ones, so older answers files still work', () => {
    const choices = step('google', study)?.fields[0]?.choices ?? [];
    expect(choices).toEqual([
      'fixture-flash',
      'fixture-flash-slow',
      'fixture-pro',
      'gemini-3.5-flash',
      'gemini-3.5-flash-lite',
      'other',
    ]);
  });

  it('offers its own short list and says nothing of a study when there is none for the provider', () => {
    for (const results of [study, null]) {
      const one = step('anthropic', results);
      expect(one?.help).not.toContain('Ranked by');
      expect(one?.fields[0]?.choices).toEqual([...FALLBACK_SUGGESTIONS.anthropic.suggested, 'other']);
    }
  });

  it("the shipped descriptor offers the study's own pick first", () => {
    const field = googleLlm.wizardSteps.flatMap((s) => s.fields).find((f) => f.name === 'model');
    expect(field?.choices?.[0]).toBe(MODEL_SUGGESTIONS.google.default);
  });

  it("shows each ranked model's numbers beside it, and marks the pick, in the options of the choice", () => {
    const pick = MODEL_SUGGESTIONS.google.default;
    const option = choiceOption('llm.google.model', pick);
    expect(option.label).toBe(`${pick} (recommended)`);
    expect(option.note).toMatch(/in other words.*\$[\d.]+ a call; [\d.]+ s wait/);
    const second = MODEL_SUGGESTIONS.google.suggested[1] as string;
    expect(choiceOption('llm.google.model', second).label).toBe(second);
    expect(choiceOption('llm.google.model', second).note).toBeDefined();
    // Only the three providers' own model fields are ranked.
    expect(choiceOption('llm.openai-compatible.model', 'llama3.2').note).toBeUndefined();
  });
});

describe('describeModel', () => {
  it('says what the wizard prints beside a model, and when it is below the bar', () => {
    const [ranked] = rankModels([model({ id: 'q', other: 10, costCall: 0.0071, waitMs: 2449 })], 'fast-receptionist');
    expect(describeModel(ranked as never, 'fast-receptionist')).toBe(
      'answers 10/45 in other words, 44/45 in the same words; $0.0071 a call; 2.4 s wait (below the bar for a fast receptionist) (not recommended for memory-heavy roles)',
    );
    const [unpriced] = rankModels([model({ costCall: null })], 'fast-receptionist');
    expect(describeModel(unpriced as never, 'fast-receptionist')).toContain('cost not known');
  });
});

describe('the study that ships', () => {
  it('is the copy of docs/research/model-study/latest/ (npm run model-study writes both)', () => {
    const latest = readStudy(LATEST);
    expect(latest).toBeDefined();
    expect(snapshotSource(latest as StudyResults)).toBe(readFileSync(SNAPSHOT_FILE, 'utf8'));
  });

  it('names the date it was run and only models a Cardea adapter can run', () => {
    expect(STUDY_SNAPSHOT.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(STUDY_SNAPSHOT.models.length).toBeGreaterThan(0);
    expect(STUDY_SNAPSHOT.models.every((m) => m.provider !== null)).toBe(true);
  });

  it('gives every provider a default that is in its own short list', () => {
    for (const suggestions of Object.values(MODEL_SUGGESTIONS)) {
      expect(suggestions.suggested[0]).toBe(suggestions.default);
    }
  });
});
