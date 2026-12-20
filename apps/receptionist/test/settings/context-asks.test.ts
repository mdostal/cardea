// PANT-2946 (S13.8, G29): the lines a context-first ask is drafted from are the `context_asks.*` settings. Senders
// read this text, so every key is protected like `sellers.standing_offer` (D41): a script cannot set one, and a
// person at the prompt can. Invented wording only.
import { describe, expect, it } from 'vitest';
import { CONTEXT_ASK_KEYS, CONTEXT_ASK_LINE_MAX, contextAsksOf } from '../../src/settings/context-asks.js';
import { protectedBlockOf } from '../../src/settings/protected.js';
import { parseSettingsDocument } from '../../src/settings/schema.js';
import { settingsHome, snapshot } from './helpers.js';

const person = { confirm: async () => true };

describe('PANT-2946 settings: context_asks', () => {
  it('every line is protected: refused to a script, set by a person at the prompt, cleared with none', async () => {
    for (const key of CONTEXT_ASK_KEYS) expect(protectedBlockOf(`context_asks.${key}`), key).toBe('context_asks');
    const h = await settingsHome();
    expect((await h.run(['settings', 'show', 'studio'])).out).toMatch(/^context_asks\.opening\s+none$/m);

    const before = await snapshot(h);
    for (const extra of [[], ['--yes']]) {
      const scripted = await h.run([
        'settings',
        'set',
        'studio',
        'context_asks.opening',
        'Thanks for writing.',
        ...extra,
      ]);
      expect(scripted.code).toBe(1);
      expect(scripted.err).toMatch(/A person must confirm this in an interactive terminal/);
    }
    expect(await snapshot(h)).toEqual(before);

    const asked: string[] = [];
    const confirm = {
      confirm: async (description: string) => {
        asked.push(description);
        return true;
      },
    };
    for (const [key, value] of [
      ['context_asks.opening', 'Thanks for reaching out about the role.'],
      ['context_asks.compensation', 'Could you share the budget for this engagement?'],
      ['context_asks.general', 'Could you tell me a little more about the firm and the work?'],
    ] as const) {
      const set = await h.run(['settings', 'set', 'studio', key, value], confirm);
      expect(set.code, `${key}: ${set.err}`).toBe(0);
    }
    expect(asked[0]).toMatch(/context-first reply/);
    const document = (await h.stored('studio')).document as object;
    expect(contextAsksOf(document)).toEqual({
      opening: 'Thanks for reaching out about the role.',
      compensation: 'Could you share the budget for this engagement?',
      general: 'Could you tell me a little more about the firm and the work?',
    });
    expect((await h.run(['settings', 'show', 'studio'])).out).toMatch(
      /^context_asks\.compensation\s+Could you share the budget for this engagement\?$/m,
    );

    expect((await h.run(['settings', 'set', 'studio', 'context_asks.general', 'none'], person)).code).toBe(0);
    expect(contextAsksOf((await h.stored('studio')).document as object).general).toBeUndefined();
  });

  it('refuses a line over its cap or with a line break, as a setting and in a stored document', async () => {
    const h = await settingsHome();
    const before = await snapshot(h);
    for (const value of ['x'.repeat(CONTEXT_ASK_LINE_MAX + 1), 'two\nlines']) {
      const refused = await h.run(['settings', 'set', 'studio', 'context_asks.scope', value], person);
      expect(refused.code).toBe(1);
    }
    expect(await snapshot(h)).toEqual(before);
    const { document } = (before as { stored: { document: object } }).stored;
    expect(() => parseSettingsDocument({ ...document, context_asks: { scope: 'What is the scope?' } })).not.toThrow();
    expect(() => parseSettingsDocument({ ...document, context_asks: { nonsense: 'x' } })).toThrow(/context_asks/);
    expect(() => parseSettingsDocument({ ...document, context_asks: { role: 'a\u0007b' } })).toThrow(
      /context_asks\.role/,
    );
  });
});
