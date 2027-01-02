// PANT-3530: "Learn from my calls". What the operator brings (a file, Circleback notes, their own lines of a call) is
// read on this install for sentences that state a rule; each suggestion carries the sentence it came from, verbatim,
// and nothing is applied. Placeholder numbers and addresses only.
import { describe, expect, it } from 'vitest';
import type { HomePath } from '../../src/home/resolve.js';
import { createOperationContext } from '../../src/operations/context.js';
import { rulesLearnOperation } from '../../src/operations/ops/your-rules.js';
import type { CallRecordsAccess } from '../../src/operations/types.js';
import { LEARNED_MAX, learnRules, rulesIn, sentencesOf } from '../../src/rules-learn/suggest.js';

const pairs = (sentence: string) => rulesIn(sentence).map((found) => [found.key, found.value]);

describe('rules found in a sentence', () => {
  it('finds who always and never gets through', () => {
    expect(pairs('Always put +1 303 555 0199 straight through.')).toEqual([
      ['house_rules.always_through.add', '+13035550199'],
    ]);
    expect(pairs('Never let ops@example.com through to me.')).toEqual([
      ['house_rules.never_through.add', 'ops@example.com'],
    ]);
    expect(pairs('Block +13035550111 please')).toEqual([['house_rules.never_through.add', '+13035550111']]);
    expect(pairs('Always be polite to callers')).toEqual([]);
  });

  it('finds what is urgent and when', () => {
    expect(pairs('A server outage is urgent')).toEqual([['house_rules.urgent_signs.add', 'server outage']]);
    expect(pairs('Urgent only between 8am and 8pm')).toEqual([['house_rules.urgent_hours', '08:00-20:00']]);
    expect(pairs('Urgent calls 07:30-21:00 only')).toEqual([['house_rules.urgent_hours', '07:30-21:00']]);
    expect(pairs('That is urgent')).toEqual([]);
  });

  it('finds what it may never say, prices and one-pagers', () => {
    expect(rulesIn('Never promise a delivery date.')).toEqual([
      { key: 'answers.never_say', value: 'delivery date', via: 'settings.rules.set' },
    ]);
    expect(pairs("Don't ever quote prices on the phone")).toEqual([['house_rules.prices_from_knowledge', 'true']]);
    expect(pairs('Ask sellers to send a one-pager')).toEqual([['house_rules.ask_one_pager', 'true']]);
  });

  it('finds referral terms and the partner question', () => {
    expect(pairs('For a referral we pay 10%')).toEqual([['persona.referral.we_pay', '10']]);
    expect(pairs('Partners who refer clients, they pay 10-15 percent')).toEqual([
      ['persona.referral.they_pay', '10-15'],
    ]);
    expect(pairs('Ask partners which way the work goes')).toEqual([['house_rules.partner_direction', 'true']]);
  });

  it('finds how things reach the operator', () => {
    expect(pairs('Only tell me when the score is above 70')).toEqual([
      ['house_rules.delivery', 'above_score'],
      ['house_rules.delivery_score', '70'],
    ]);
    expect(pairs('Send me a daily list of calls')).toEqual([['house_rules.delivery', 'daily']]);
    expect(pairs('Text me right away about anything')).toEqual([['house_rules.delivery', 'now']]);
  });
});

describe('learning from a text', () => {
  it('keeps each sentence as it stands and one suggestion per setting and value', () => {
    const text =
      'We spoke about pricing.\nA server outage is urgent! Send me a daily list.\nA server outage is urgent.';
    const learned = learnRules([{ source: 'file', text }]);
    expect(learned.map((rule) => [rule.key, rule.value, rule.sentence, rule.source])).toEqual([
      ['house_rules.urgent_signs.add', 'server outage', 'A server outage is urgent!', 'file'],
      ['house_rules.delivery', 'daily', 'Send me a daily list.', 'file'],
    ]);
    for (const rule of learned) expect(text).toContain(rule.sentence);
  });

  it('skips very short and very long sentences and stops at the cap', () => {
    expect(sentencesOf(`Hi. ${'x'.repeat(401)}`)).toEqual([]);
    const many = Array.from(
      { length: LEARNED_MAX + 5 },
      (_, i) => `Always put +130355501${String(i).padStart(2, '0')} through.`,
    );
    expect(learnRules([{ source: 'file', text: many.join('\n') }])).toHaveLength(LEARNED_MAX);
  });
});

const CIRCLEBACK = {
  missed: '',
  matches: '',
  cardea: { attendees: [], notes: '', transcript: '', actions: [], seconds: 0, decisions: [] },
  circleback: {
    attendees: [],
    notes: 'Discussed the launch.',
    transcript: '',
    actions: ['Ask sellers to send a one-pager'],
    seconds: 60,
    decisions: [],
  },
};

function fakeRecords(): CallRecordsAccess {
  return {
    listCalls: async () => [{ id: 'c-1' }, { id: 'c-2' }],
    getCall: async (id: string) => ({
      call: { id },
      turns: [
        { idx: 0, role: 'party', text: 'Always put +13035550123 straight through.' },
        { idx: 1, role: 'operator', text: id === 'c-2' ? 'A server outage is urgent.' : 'Thanks.' },
      ],
    }),
    comparison: async (id: string) =>
      id === 'c-1' ? { state: 'compared', result: JSON.stringify(CIRCLEBACK) } : { state: 'waiting', result: null },
  } as unknown as CallRecordsAccess;
}

const learn = (input: Record<string, unknown>, scopes: string[] = ['read', 'read_sensitive']) =>
  rulesLearnOperation.handler(
    createOperationContext({
      home: '/nowhere' as HomePath,
      via: 'api',
      scopes: scopes as never,
      services: { callRecords: async () => fakeRecords() } as never,
    }),
    rulesLearnOperation.input.parse({ slug: 'studio', ...input }),
  );

describe('rules.learn', () => {
  it('reads Circleback notes and the operator lines of recent calls, never what a caller said', async () => {
    const result = await learn({ calls: 2 });
    expect(result.calls_read).toBe(2);
    expect(result.suggestions.map((s) => [s.key, s.source])).toEqual([
      ['house_rules.ask_one_pager', 'circleback c-1'],
      ['house_rules.urgent_signs.add', 'call c-2'],
    ]);
    expect(result.suggestions.some((s) => s.key === 'house_rules.always_through.add')).toBe(false);
  });

  it('reads a file without touching calls', async () => {
    const result = await learn({ text: 'Never let +13035550111 through.' });
    expect(result).toMatchObject({ calls_read: 0, suggestions: [{ key: 'house_rules.never_through.add' }] });
  });

  it('needs a file or a number of calls, and the read_sensitive scope', async () => {
    expect(rulesLearnOperation.input.safeParse({ slug: 'studio' }).success).toBe(false);
    await expect(learn({ text: 'Send me a daily list.' }, ['read'])).rejects.toThrow(/read_sensitive/);
  });
});
