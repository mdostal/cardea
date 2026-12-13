import { describe, expect, it } from 'vitest';
import { DEFAULT_ANSWER_RULES } from '../../src/answers/rules.js';
import { settingsDocument } from '../../src/settings/schema.js';
import { settingsHome } from './helpers.js';

describe('R0.15 settings: response rules (B5.7)', () => {
  it('unknown keys survive a round trip', async () => {
    const h = await settingsHome();
    const rules = async () => ((await h.stored('studio')).document as { response_rules: unknown }).response_rules;
    // A block this version knows nothing about, as a later feature stores it: it carries its own version.
    const screening = { version: 3, questions: ['What is the call about?'], nested: { keep: true } };

    await h.storeRuleBlock('studio', 'screening', screening);
    expect(await rules()).toEqual({ version: 1, may_respond: false, screening });

    // Changes to other settings, through the CLI and a second connection, leave it exactly as it was.
    expect(
      (await h.run(['settings', 'set', 'studio', 'response_rules.may_respond', 'true'], { confirm: async () => true }))
        .code,
    ).toBe(0);
    expect((await h.run(['settings', 'set', 'studio', 'level', 'responding', '--yes'])).code).toBe(0);
    expect((await h.run(['settings', 'adapter', 'studio', 'memory', 'memory.other', '--yes'])).code).toBe(0);
    expect(await rules()).toEqual({ version: 1, may_respond: true, screening });

    // The block's version is its own: the document and the rules keep theirs.
    expect(((await h.stored('studio')).document as { settings_version: number }).settings_version).toBe(1);
    // `settings show` names the block and its version and prints none of its content.
    const shown = await h.run(['settings', 'show', 'studio']);
    expect(shown.out).toMatch(/^response_rules\.screening\s+version 3$/m);
    expect(shown.out).not.toContain('What is the call about?');

    // A block that carries no version of its own, or whose name is not one, makes the document not valid.
    const { document } = (await h.stored('studio')) as { document: { response_rules: object } };
    const withBlock = (name: string, block: unknown) =>
      settingsDocument.safeParse({ ...document, response_rules: { ...document.response_rules, [name]: block } });
    expect(withBlock('booking', { version: 1, enabled: true }).success).toBe(true);
    expect(withBlock('booking', { enabled: true }).success).toBe(false);
    expect(withBlock('Bad Name', { version: 1 }).success).toBe(false);

    // `answers` is this version's own block: a key or a version it does not know is refused, never ignored.
    const answers = { ...DEFAULT_ANSWER_RULES, never_say: ['home address'] };
    expect(withBlock('answers', answers).success).toBe(true);
    for (const wrong of [
      { ...answers, version: 2 },
      { ...answers, extra: true },
      { ...answers, sources: ['policy'] },
      { ...answers, max_entries_per_turn: 6 },
      { ...answers, never_say: ['a'] },
    ]) {
      expect(withBlock('answers', wrong).success).toBe(false);
    }
  });
});
