import { describe, expect, it } from 'vitest';
import { slug } from '../store/fixtures.js';
import { CLI, settingsHome } from './helpers.js';

describe('R0.15 settings: response rules (B5.7)', () => {
  it('unknown keys survive a round trip', async () => {
    const h = await settingsHome();
    const rules = async () => ((await h.stored('studio')).document as { response_rules: unknown }).response_rules;
    // A block this version knows nothing about, as a later feature stores it: it carries its own version.
    const screening = { version: 3, questions: ['What is the call about?'], nested: { keep: true } };

    const stored = await h.service.setRuleBlock(
      h.home,
      { slug: slug('studio'), name: 'screening', block: screening },
      CLI,
    );
    expect(stored).toMatchObject({ ok: true, setting: 'response_rules.screening', changed: true, revision: 2 });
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

    // A block that carries no version of its own is refused, and so is one named like a known key.
    for (const [name, block] of [
      ['booking', { enabled: true }],
      ['may_respond', { version: 1 }],
      ['Bad Name', { version: 1 }],
    ] as const) {
      expect(await h.service.setRuleBlock(h.home, { slug: slug('studio'), name, block }, CLI)).toMatchObject({
        ok: false,
      });
    }
    expect(await rules()).toEqual({ version: 1, may_respond: true, screening });
  });
});
