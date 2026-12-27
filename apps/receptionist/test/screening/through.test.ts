// PANT-3530: who always gets through, who never does, and what an urgent caller gets at this hour. The lists hold
// numbers and addresses; a call carries only the channel's contact id, so the match is made on derived ids. Invented
// numbers and addresses only.
import { describe, expect, it } from 'vitest';
import { receptionistLine } from '../../src/channels/console/render.js';
import { deriveContactId } from '../../src/contracts/contact.js';
import { ALWAYS_THROUGH_LINE, createScreeningPolicy } from '../../src/screening/index.js';
import { operatorBlockText } from '../../src/screening/rules-text.js';
import { callerRuleOf, throughRulesOf } from '../../src/screening/through.js';
import { houseRulesOf } from '../../src/settings/house-rules.js';
import { conversationFixture, runScriptedConversation } from '../support/scripted-conversation.js';
import { baseConfig } from './fixtures.js';

const SALT = 'salt-one';
const BOSS = '+15550100111';
const PEST = 'pest@spam.example';
const phone = (number: string) => deriveContactId(SALT, 'phone', number);
const rules = houseRulesOf({ house_rules: { always_through: [BOSS], never_through: [PEST, '+15550100999'] } });

describe('who always or never gets through', () => {
  it('matches a listed number or address by the contact id the channel derives', () => {
    expect(callerRuleOf(rules, { contactId: phone('+15550100999'), assurance: 'claimed' }, SALT)).toBe('never');
    expect(callerRuleOf(rules, { contactId: deriveContactId(SALT, 'email', PEST), assurance: 'verified' }, SALT)).toBe(
      'never',
    );
    expect(callerRuleOf(rules, { contactId: phone(BOSS), assurance: 'carrier_attested' }, SALT)).toBe('always');
    expect(callerRuleOf(rules, { contactId: phone('+15550100222'), assurance: 'verified' }, SALT)).toBeUndefined();
  });

  it('puts nobody through on a number the line did not vouch for, or under another install salt', () => {
    expect(callerRuleOf(rules, { contactId: phone(BOSS), assurance: 'claimed' }, SALT)).toBeUndefined();
    expect(callerRuleOf(rules, { contactId: phone(BOSS), assurance: 'verified' }, 'salt-two')).toBeUndefined();
    expect(callerRuleOf(rules, undefined, SALT)).toBeUndefined();
  });

  it('lets never win when a caller is on both lists', () => {
    const both = houseRulesOf({ house_rules: { always_through: [BOSS], never_through: [BOSS] } });
    expect(callerRuleOf(both, { contactId: phone(BOSS), assurance: 'verified' }, SALT)).toBe('never');
  });

  it('reads the urgent hours in the booking time zone', () => {
    const noonUtc = Date.parse('2026-03-02T12:00:00Z');
    const inside = throughRulesOf(rules, { salt: SALT, atMs: noonUtc, timeZone: 'UTC' });
    expect(inside).toEqual({ urgent: { signs: rules.urgent_signs, hours: '08:00-20:00', now: true } });
    // Noon in UTC is early morning in Los Angeles, before 08:00.
    expect(throughRulesOf(rules, { salt: SALT, atMs: noonUtc, timeZone: 'America/Los_Angeles' }).urgent?.now).toBe(
      false,
    );
    expect(throughRulesOf(rules, { salt: SALT, atMs: noonUtc, timeZone: 'Not/AZone' }).urgent?.now).toBe(false);
    const none = houseRulesOf({ house_rules: { urgent_signs: [] } });
    expect(throughRulesOf(none, { salt: SALT, atMs: noonUtc, timeZone: 'UTC' })).toEqual({});
  });
});

describe('the rules a listed or urgent caller runs under', () => {
  const urgent = { signs: ['The roof is leaking'], hours: '08:00-20:00', now: true };
  const houseRules = { pricesFromKnowledge: true, askOnePager: true, partnerDirection: true };

  it('tells the model to put an always-through caller straight through, only when there is a target', () => {
    const config = baseConfig();
    expect(operatorBlockText({ ...config, houseRules: { ...houseRules, caller: 'always' } })).toContain(
      ALWAYS_THROUGH_LINE,
    );
    expect(
      operatorBlockText({ ...config, forwardTargets: [], houseRules: { ...houseRules, caller: 'always' } }),
    ).not.toContain(ALWAYS_THROUGH_LINE);
    expect(operatorBlockText(config)).not.toContain(ALWAYS_THROUGH_LINE);
  });

  it('puts an urgent caller through inside the hours and takes an URGENT message outside them', () => {
    const config = baseConfig();
    const inside = operatorBlockText({ ...config, houseRules: { ...houseRules, urgent } });
    expect(inside).toContain('- The roof is leaking');
    expect(inside).toContain('inside the operator');
    const outside = operatorBlockText({ ...config, houseRules: { ...houseRules, urgent: { ...urgent, now: false } } });
    expect(outside).toContain('outside the operator');
    expect(outside).toContain('"URGENT:"');
    const noTarget = operatorBlockText({ ...config, forwardTargets: [], houseRules: { ...houseRules, urgent } });
    expect(noTarget).toContain('Nobody can be put through now');
  });

  it('only takes a message from a never-through caller, even when the model would forward', async () => {
    const config = { ...baseConfig(), houseRules: { ...houseRules, caller: 'never' as const } };
    const run = await runScriptedConversation(conversationFixture('fit-forward.convo.yaml'), { config });
    expect(run.lines[0]).toBe(receptionistLine(createScreeningPolicy(config).openingLine('message_only')));
    expect(run.outcome.kind).toBe('message_taken');
  });
});
