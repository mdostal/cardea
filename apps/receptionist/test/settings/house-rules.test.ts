// PANT-3530: the operator's own rules for calls are one settings block, `house_rules`. Sensible rules are on from
// the start without anything stored: prices only from the knowledge, a seller asked for a one-page summary, a partner
// asked which way the work goes, the one-pager email held for a yes. The keys that widen what a caller hears or
// gets, or send on the operator's behalf, are protected (D41); blocking a caller, urgency and delivery are not.
// Invented numbers and addresses only.
import { describe, expect, it } from 'vitest';
import { callerKey, houseRulesOf, withinHours } from '../../src/settings/house-rules.js';
import { protectedBlockOf } from '../../src/settings/protected.js';
import { settingsHome, snapshot } from './helpers.js';

const person = { confirm: async () => true };

describe('PANT-3530 house rules', () => {
  it('fills in the sensible defaults when nothing is stored', () => {
    expect(houseRulesOf({})).toEqual({
      prices_from_knowledge: true,
      ask_one_pager: true,
      one_pager_auto_send: false,
      partner_direction: true,
      always_through: [],
      never_through: [],
      urgent_signs: ['It is urgent or an emergency', 'Something is down or broken right now', 'A deadline is today'],
      urgent_hours: '08:00-20:00',
      questions_first_project: 2,
      questions_first_job: 0,
      questions_first_partner: 0,
      questions_first_other: 0,
      delivery: 'now',
      delivery_score: 70,
    });
  });

  it('reads a caller as a phone number in international form or an email address, and nothing else', () => {
    expect(callerKey('+1 (555) 010-0199')).toBe('+15550100199');
    expect(callerKey('Someone@Example.test')).toBe('someone@example.test');
    expect(callerKey('5550100')).toBeUndefined();
    expect(callerKey('the bank')).toBeUndefined();
  });

  it('tells whether a time is inside the hours, also for hours past midnight', () => {
    const at = (iso: string) => Date.parse(iso);
    expect(withinHours('08:00-20:00', at('2026-03-02T09:30:00Z'), 'UTC')).toBe(true);
    expect(withinHours('08:00-20:00', at('2026-03-02T21:00:00Z'), 'UTC')).toBe(false);
    expect(withinHours('22:00-06:00', at('2026-03-02T23:00:00Z'), 'UTC')).toBe(true);
    expect(withinHours('22:00-06:00', at('2026-03-02T12:00:00Z'), 'UTC')).toBe(false);
  });

  it('protects the keys that widen what a caller hears or gets, and only those', () => {
    for (const key of [
      'house_rules.prices_from_knowledge',
      'house_rules.ask_one_pager',
      'house_rules.one_pager_auto_send',
      'house_rules.partner_direction',
      'house_rules.always_through.add',
    ])
      expect(protectedBlockOf(key), key).toBe('house_rules');
    for (const key of [
      'house_rules.always_through.remove',
      'house_rules.never_through.add',
      'house_rules.never_through.remove',
      'house_rules.urgent_signs.add',
      'house_rules.urgent_hours',
      'house_rules.questions_first_project',
      'house_rules.delivery',
      'house_rules.delivery_score',
    ])
      expect(protectedBlockOf(key), key).toBeUndefined();
  });

  it('sets, refuses and shows the rules through the settings service', async () => {
    const h = await settingsHome();
    const before = await snapshot(h);
    const scripted = await h.run(['settings', 'set', 'studio', 'house_rules.prices_from_knowledge', 'false', '--yes']);
    expect(scripted.code).toBe(1);
    expect(scripted.err).toMatch(/A person must confirm this in an interactive terminal/);
    for (const [key, value] of [
      ['house_rules.never_through.add', 'the bank'],
      ['house_rules.urgent_hours', '8-20'],
      ['house_rules.delivery', 'weekly'],
      ['house_rules.delivery_score', '101'],
      ['house_rules.questions_first_project', '6'],
      ['house_rules.questions_first_other', 'two'],
    ])
      expect((await h.run(['settings', 'set', 'studio', key as string, value as string])).code, value).toBe(1);
    expect(await snapshot(h)).toEqual(before);

    const set = async (key: string, value: string) =>
      expect((await h.run(['settings', 'set', 'studio', key, value], person)).err, key).toBe('');
    await set('house_rules.prices_from_knowledge', 'false');
    await set('house_rules.always_through.add', '+1 555 010 0199');
    await set('house_rules.never_through.add', 'Pushy@Example.test');
    await set('house_rules.urgent_signs.add', 'The site is down');
    await set('house_rules.urgent_hours', '07:30-22:00');
    await set('house_rules.delivery', 'above_score');
    await set('house_rules.delivery_score', '80');
    await set('house_rules.questions_first_project', '0');
    await set('house_rules.questions_first_job', '3');
    const rules = houseRulesOf((await h.stored('studio')).document as object);
    expect(rules).toMatchObject({
      prices_from_knowledge: false,
      always_through: ['+15550100199'],
      never_through: ['pushy@example.test'],
      urgent_hours: '07:30-22:00',
      delivery: 'above_score',
      delivery_score: 80,
      questions_first_project: 0,
      questions_first_job: 3,
    });
    expect(rules.urgent_signs).toContain('The site is down');
    const shown = (await h.run(['settings', 'show', 'studio'])).out;
    expect(shown).toMatch(/^house_rules\.never_through\s+pushy@example\.test$/m);
    expect(shown).toMatch(/^house_rules\.delivery\s+above_score$/m);

    await set('house_rules.never_through.remove', 'pushy@example.test');
    expect(houseRulesOf((await h.stored('studio')).document as object).never_through).toEqual([]);
  });
});
