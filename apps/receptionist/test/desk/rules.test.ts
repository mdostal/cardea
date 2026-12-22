// S13.16 (PANT-3239, D103): the install desk rules are routing only, versioned, and validated.
import { describe, expect, it } from 'vitest';
import { checkDeskTargets, type DeskFacts, deskRulesSchema, matchDeskRule } from '../../src/desk/rules.js';
import { approvalCode } from '../../src/operations/interactive/approvals.js';

const RULES = deskRulesSchema.parse({
  rules: [
    { id: 'scams', when: { verdict: 'suspect' }, to: 'front', category: 'scam' },
    { id: 'linkedin_leads', when: { source: 'linkedin', class: 'lead' }, to: 'studio', category: 'lead' },
    { id: 'vip', when: { sender_flag: 'known' }, to: 'studio', category: 'other' },
    { id: 'level', when: { level_id: 'level-2' }, to: 'front', category: 'reverse_call_check' },
  ],
  default: 'front',
});

const UNKNOWN: DeskFacts = {
  source: 'unknown',
  senderFlags: [],
  verdict: 'unknown',
  levelId: 'unknown',
  class: 'unknown',
};

describe('S13.16 desk rule matching', () => {
  it('takes the first rule that matches', () => {
    expect(matchDeskRule(RULES, { ...UNKNOWN, source: 'linkedin', class: 'lead', verdict: 'suspect' })).toEqual({
      rule: 'scams',
      to: 'front',
      category: 'scam',
    });
    expect(matchDeskRule(RULES, { ...UNKNOWN, source: 'linkedin', class: 'lead', verdict: 'clear' })).toEqual({
      rule: 'linkedin_leads',
      to: 'studio',
      category: 'lead',
    });
    expect(matchDeskRule(RULES, { ...UNKNOWN, senderFlags: ['known'] })).toMatchObject({ rule: 'vip' });
    expect(matchDeskRule(RULES, { ...UNKNOWN, levelId: 'level-2' })).toMatchObject({ rule: 'level' });
  });

  it('matches no specific value on unknown facts and falls to the default as other', () => {
    expect(matchDeskRule(RULES, UNKNOWN)).toEqual({ rule: 'default', to: 'front', category: 'other' });
    expect(matchDeskRule(RULES, { ...UNKNOWN, source: 'mail', class: 'lead' })).toMatchObject({ rule: 'default' });
  });

  it('refuses a duplicate id, an unknown predicate, an action field and a missing default', () => {
    const rule = { id: 'a', when: {}, to: 'front', category: 'other' };
    expect(deskRulesSchema.safeParse({ rules: [rule, rule], default: 'front' }).success).toBe(false);
    expect(deskRulesSchema.safeParse({ rules: [{ ...rule, when: { subject: 'x' } }], default: 'front' }).success).toBe(
      false,
    );
    expect(deskRulesSchema.safeParse({ rules: [{ ...rule, reply: 'hi' }], default: 'front' }).success).toBe(false);
    expect(
      deskRulesSchema.safeParse({ rules: [{ ...rule, to: 'person@example.com' }], default: 'front' }).success,
    ).toBe(false);
    expect(deskRulesSchema.safeParse({ rules: [rule] }).success).toBe(false);
    expect(deskRulesSchema.safeParse({ rules: [{ ...rule, category: 'urgent' }], default: 'front' }).success).toBe(
      false,
    );
  });

  it('needs every destination and the default to be a receptionist here, not one being removed', () => {
    const here = new Map([
      ['front', 'ready'],
      ['studio', 'blocked'],
    ]);
    expect(checkDeskTargets(RULES, here)).toBeUndefined();
    expect(checkDeskTargets({ ...RULES, default: 'elsewhere' }, here)).toMatchObject({ code: 'missing_default' });
    expect(checkDeskTargets(RULES, new Map([...here, ['studio', 'removing']]))).toMatchObject({
      code: 'foreign_destination',
    });
  });

  it('draws approval codes from the unambiguous alphabet', () => {
    expect(approvalCode()).toMatch(/^[ACDEFGHJKMNPQRTUVWXY34679]{3}-[ACDEFGHJKMNPQRTUVWXY34679]{3}$/);
    expect(approvalCode(() => 0)).toBe('AAA-AAA');
  });
});
