// PANT-3316 (D106): the improvement loop's settings. `improve.auto.<kind>` is protected (D41): switching a kind to
// `auto` is the person's standing agreement, given at the terminal, so a script cannot set it. `improve.bar` is an
// ordinary setting, as is `improve.budget_cents`, the most one run spends. The text the loop writes is validated
// in a stored document like any other operator text. Invented wording only.
import { describe, expect, it } from 'vitest';
import { AUTO_KIND_KEYS as CORE_AUTO_KIND_KEYS } from '../../src/calls/improve.js';
import { AUTO_KIND_KEYS, improveOf, inQuestionOrder } from '../../src/settings/improve.js';
import { protectedBlockOf } from '../../src/settings/protected.js';
import { parseSettingsDocument } from '../../src/settings/schema.js';
import { settingsHome, snapshot } from './helpers.js';

const person = { confirm: async () => true };
const improve = async (h: Awaited<ReturnType<typeof settingsHome>>) =>
  improveOf((await h.stored('studio')).document as object);

describe('PANT-3316 settings: improve', () => {
  it('the auto kinds are the ones the loop knows, and every improve.auto key is protected', () => {
    expect(AUTO_KIND_KEYS).toEqual(CORE_AUTO_KIND_KEYS);
    for (const kind of Object.keys(AUTO_KIND_KEYS)) expect(protectedBlockOf(`improve.auto.${kind}`)).toBe('improve');
    expect(protectedBlockOf('improve.bar')).toBeUndefined();
    expect(protectedBlockOf('improve.budget_cents')).toBeUndefined();
  });

  it('a script cannot switch a kind to auto; a person at the prompt can, and back to ask', async () => {
    const h = await settingsHome();
    const before = await snapshot(h);
    for (const extra of [[], ['--yes']]) {
      const scripted = await h.run(['settings', 'set', 'studio', 'improve.auto.style_notes', 'auto', ...extra]);
      expect(scripted.code).toBe(1);
      expect(scripted.err).toMatch(/A person must confirm this in an interactive terminal/);
    }
    expect(await snapshot(h)).toEqual(before);

    const set = await h.run(['settings', 'set', 'studio', 'improve.auto.style_notes', 'auto'], person);
    expect(set.code, set.err).toBe(0);
    expect((await improve(h)).auto).toMatchObject({ style_notes: 'auto', examples: 'ask' });
    expect((await h.run(['settings', 'show', 'studio'])).out).toMatch(/^improve\.auto\.style_notes\s+auto$/m);
    expect((await h.run(['settings', 'set', 'studio', 'improve.auto.style_notes', 'ask'], person)).code).toBe(0);
    expect((await improve(h)).auto.style_notes).toBe('ask');
    const bad = await h.run(['settings', 'set', 'studio', 'improve.auto.style_notes', 'always'], person);
    expect(bad.code).toBe(1);
    expect(bad.err).toMatch(/improve\.auto\.style_notes must be ask, auto/);
  });

  it('the bar and the money limit of a run are set in range', async () => {
    const h = await settingsHome();
    expect((await improve(h)).bar).toBe(70);
    expect((await h.run(['settings', 'set', 'studio', 'improve.bar', '80'])).code).toBe(0);
    expect((await improve(h)).bar).toBe(80);
    for (const value of ['0', '101', '7.5', 'high']) {
      expect((await h.run(['settings', 'set', 'studio', 'improve.bar', value])).code, value).toBe(1);
    }
    expect((await improve(h)).budget_cents).toBe(50);
    expect((await h.run(['settings', 'set', 'studio', 'improve.budget_cents', '0'])).code).toBe(0);
    expect((await improve(h)).budget_cents).toBe(0);
    for (const value of ['-1', '10001', '1.5']) {
      expect((await h.run(['settings', 'set', 'studio', 'improve.budget_cents', value])).code, value).toBe(1);
    }
  });

  it('a stored document refuses loop text over its cap or on two lines', () => {
    const base = { improve: { style_notes: ['Keep it short.'] } };
    expect(improveOf(base).style_notes).toEqual(['Keep it short.']);
    for (const improve of [
      { style_notes: ['two\nlines'] },
      { style_notes: ['x'.repeat(161)] },
      { knowledge_drafts: Array.from({ length: 11 }, (_, i) => `fact ${i}`) },
      { question_order: ['Not An Id'] },
      { auto: { examples: 'always' } },
      { auto: { persona: 'auto' } },
    ]) {
      expect(() => parseSettingsDocument({ improve }), JSON.stringify(improve)).toThrow();
    }
  });

  it('question order puts the listed ids first and keeps the rest in place', () => {
    const qs = [{ id: 'name' }, { id: 'company' }, { id: 'reason' }, { id: 'budget' }];
    expect(inQuestionOrder(qs, []).map((q) => q.id)).toEqual(['name', 'company', 'reason', 'budget']);
    expect(inQuestionOrder(qs, ['reason', 'gone']).map((q) => q.id)).toEqual(['reason', 'name', 'company', 'budget']);
  });
});
