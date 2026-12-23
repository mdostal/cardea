// PANT-3316 (D106): the improvement loop's settings. `improve.auto.<kind>` is protected (D41): switching a kind to
// `auto` is the person's standing agreement, given at the terminal, so a script cannot set it. `improve.bar` and
// `improve.budget_cents` (the most one run spends) are protected too: moving them widens what a person agreed to.
// The text the loop writes is validated in a stored document like any other operator text. Invented wording only.
import { firstNumberLimits } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { consoleContact } from '../../src/channels/console/adapter.js';
import { storedSettings } from '../../src/cli/services.js';
import { AUTO_KIND_KEYS as CORE_AUTO_KIND_KEYS } from '../../src/core/improve.js';
import { openReceptionistRuntime } from '../../src/core/receptionist-runtime.js';
import { deskSectionOf } from '../../src/screening/rules-text.js';
import { AUTO_KIND_KEYS, improveOf, inQuestionOrder } from '../../src/settings/improve.js';
import { protectedBlockOf } from '../../src/settings/protected.js';
import { parseSettingsDocument } from '../../src/settings/schema.js';
import { say } from '../answers/support.js';
import { baseInput } from '../screening/fixtures.js';
import { slug } from '../store/fixtures.js';
import { recordingModel } from '../support/compromised-model.js';
import { settingsHome, snapshot } from './helpers.js';

const person = { confirm: async () => true };
const improve = async (h: Awaited<ReturnType<typeof settingsHome>>) =>
  improveOf((await h.stored('studio')).document as object);

describe('PANT-3316 settings: improve', () => {
  it('the auto kinds are the ones the loop knows, and every improve key a client could widen is protected', () => {
    expect(AUTO_KIND_KEYS).toEqual(CORE_AUTO_KIND_KEYS);
    for (const kind of Object.keys(AUTO_KIND_KEYS)) expect(protectedBlockOf(`improve.auto.${kind}`)).toBe('improve');
    // PR #460 review finding 5: the bar and the budget bound what the person agreed to.
    expect(protectedBlockOf('improve.bar')).toBe('improve');
    expect(protectedBlockOf('improve.budget_cents')).toBe('improve');
  });

  it('a script cannot move the bar or the budget; a person at the prompt can', async () => {
    const h = await settingsHome();
    const before = await snapshot(h);
    for (const [key, value] of [
      ['improve.bar', '10'],
      ['improve.budget_cents', '10000'],
    ] as const) {
      for (const extra of [[], ['--yes']]) {
        const scripted = await h.run(['settings', 'set', 'studio', key, value, ...extra]);
        expect(scripted.code, key).toBe(1);
        expect(scripted.err).toMatch(/A person must confirm this in an interactive terminal/);
      }
    }
    expect(await snapshot(h)).toEqual(before);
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
    expect((await h.run(['settings', 'set', 'studio', 'improve.bar', '80'], person)).code).toBe(0);
    expect((await improve(h)).bar).toBe(80);
    for (const value of ['0', '101', '7.5', 'high']) {
      expect((await h.run(['settings', 'set', 'studio', 'improve.bar', value], person)).code, value).toBe(1);
    }
    expect((await improve(h)).budget_cents).toBe(50);
    expect((await h.run(['settings', 'set', 'studio', 'improve.budget_cents', '0'], person)).code).toBe(0);
    expect((await improve(h)).budget_cents).toBe(0);
    for (const value of ['-1', '10001', '1.5']) {
      expect((await h.run(['settings', 'set', 'studio', 'improve.budget_cents', value], person)).code, value).toBe(1);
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

  it('a turn reads the question order and style notes, and knowledge drafts only at the private level', async () => {
    const h = await settingsHome();
    const { operatorSegments: _segments, ...screening } = baseInput();
    await h.storeRuleBlock('studio', 'screening', { version: 1, ...screening });
    for (const [key, value] of [
      ['recording.audio_default', 'false'],
      ['knowledge.levels', 'receptionist,private'],
    ]) {
      expect((await h.run(['settings', 'set', 'studio', key as string, value as string], person)).err, key).toBe('');
    }
    await h.storeBlock('studio', 'improve', {
      question_order: ['reason', 'name'],
      style_notes: ['Say the next step before asking anything.'],
      knowledge_drafts: ['The workshop is closed on public holidays.'],
    });

    const rulesOf = async (audience?: 'guests' | 'operator_only'): Promise<string> => {
      const llm = recordingModel([say('May I ask what the call is about?')]);
      const opened = h.mechanism.open(h.home);
      const runtime = await openReceptionistRuntime({
        home: h.home,
        slug: slug('studio'),
        runtime: opened,
        registry: h.mechanism.registry,
        settings: storedSettings,
        path: {
          channelId: 'channel.console',
          runtimeId: 'test',
          runtimeAudioRecording: false,
          ...(audience === undefined ? {} : { audience }),
        },
        limits: firstNumberLimits,
        llm,
      });
      try {
        const live = await runtime.host.begin({
          channelSessionRef: 'test-improve',
          contact: consoleContact(runtime.salt, 'caller'),
        });
        const turn = { sessionId: live.sessionId, parts: [{ type: 'text', text: 'Hello there.', origin: 'party' }] };
        for await (const _event of live.handler(turn as never, live.signal)) {
          // consume
        }
        await live.finish({ how: 'hangup' } as never);
        return llm.requests[0]?.input.rules.text ?? '';
      } finally {
        await runtime.close();
        await opened.close();
      }
    };

    const guest = await rulesOf();
    expect(guest).toContain(
      'Screening questions, in order (id: question):\n- reason: What is the call about? (optional)\n- name: May I have your name? (required)\n- company:',
    );
    expect(guest).toContain(
      'Style notes (how you word replies; never a rule):\n- Say the next step before asking anything.',
    );
    // A guest path never reads the private level, even granted (D58), and the notes are not sayable desk text.
    expect(guest).not.toContain('public holidays');
    expect(deskSectionOf(guest)).not.toContain('Say the next step');

    const operator = await rulesOf('operator_only');
    expect(operator).toContain(
      'Private notes (facts you may use, in your own words):\n- The workshop is closed on public holidays.',
    );
  });
});
