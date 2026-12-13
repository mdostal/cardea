import { createHash } from 'node:crypto';
import { composeRules, FIXED_RULES } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { SESSION_STARTED, sessionStartedRow } from '../../src/log/audit.js';
import { operations } from '../../src/operations/index.js';
import { isScriptable } from '../../src/operations/registry.js';
import { rulesHashOf } from '../../src/settings/safety.js';
import { slug } from '../store/fixtures.js';
import { CLI, OS_USER, settingsHome, snapshot } from './helpers.js';

type Safety = { rules_version: number; operator_segments: string[] };

const safety = async (h: Awaited<ReturnType<typeof settingsHome>>, name = 'studio') =>
  ((await h.stored(name)).document as { safety: Safety }).safety;

const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

/** A person at the prompt who says yes, and remembers what they were asked. */
function person(answer = true) {
  const asked: string[] = [];
  return {
    asked,
    confirm: async (description: string) => {
      asked.push(description);
      return answer;
    },
  };
}

describe('R0.15 settings: the safety block and the rules hash (B5.24)', () => {
  it('rules hash is stable and audited with old and new hash', async () => {
    // The fixed rules are shipped, versioned text; the composed text is hashed with SHA-256.
    expect(FIXED_RULES.version).toBe(1);
    expect(FIXED_RULES.text.length).toBeGreaterThan(100);
    const bare = composeRules(FIXED_RULES, []);
    const composed = composeRules(FIXED_RULES, ['Small design studios.', 'Founders of early companies.']);
    expect(composed.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(composed.hash).toBe(sha256(composed.text));
    expect(composed.text).toContain(FIXED_RULES.text);
    expect(composed.text.indexOf('Small design studios.')).toBeGreaterThan(composed.text.indexOf(FIXED_RULES.text));
    // Stable: the same rules and segments give the same hash; any change to either gives another.
    expect(composeRules(FIXED_RULES, ['Small design studios.', 'Founders of early companies.'])).toEqual(composed);
    expect(composeRules({ ...FIXED_RULES }, [])).toEqual(bare);
    expect(composeRules(FIXED_RULES, ['Founders of early companies.', 'Small design studios.']).hash).not.toBe(
      composed.hash,
    );
    expect(composeRules({ version: 2, text: FIXED_RULES.text }, []).hash).not.toBe(bare.hash);
    expect(composeRules({ ...FIXED_RULES, text: `${FIXED_RULES.text} ` }, []).hash).not.toBe(bare.hash);

    // The settings side computes the same hash from the stored block.
    const h = await settingsHome();
    expect(await safety(h)).toEqual({ rules_version: 1, operator_segments: [] });
    expect(rulesHashOf(await safety(h))).toBe(bare.hash);
    expect((await h.run(['settings', 'show', 'studio'])).out).toMatch(
      new RegExp(`^safety\\.rules_hash\\s+${bare.hash}$`, 'm'),
    );

    // A change writes one audit row with the old and new hash, and no rule text.
    const at = person();
    const set = (key: string, value: string) => h.run(['settings', 'set', 'studio', key, value], at);
    const segment = 'Small design studios.';
    expect((await set('safety.operator_segments.add', segment)).code).toBe(0);
    expect(await safety(h)).toEqual({ rules_version: 1, operator_segments: [segment] });
    const added = composeRules(FIXED_RULES, [segment]).hash;
    expect((await h.run(['settings', 'show', 'studio'])).out).toMatch(
      new RegExp(`^safety\\.rules_hash\\s+${added}$`, 'm'),
    );
    expect((await set('safety.operator_segments.remove', '1')).code).toBe(0);
    expect(await safety(h)).toEqual({ rules_version: 1, operator_segments: [] });
    // Setting the version it already has changes nothing and writes no row.
    expect((await set('safety.rules_version', '1')).code).toBe(0);

    const row = (setting_key: string, from_value: string, to_value: string) => ({
      kind: 'settings_changed',
      actor: 'operator',
      setting_key,
      from_value,
      to_value,
      surface: 'cli',
      os_user: OS_USER,
      confirmed_via: 'prompt',
      seeded: null,
    });
    const changes = (await h.audit('studio')).filter((entry) => entry.seeded === null);
    expect(changes).toEqual([
      row('safety.operator_segments', bare.hash, added),
      row('safety.operator_segments', added, bare.hash),
    ]);
    expect(JSON.stringify(await h.audit('studio'))).not.toContain('design');

    // session_started reserves the field E2 writes: the hash, never the text.
    expect(SESSION_STARTED).toBe('session_started');
    const started = { kind: SESSION_STARTED, sessionId: 'session-1', rulesHash: added };
    expect(sessionStartedRow.safeParse(started).success).toBe(true);
    expect(sessionStartedRow.safeParse({ ...started, rulesHash: segment }).success).toBe(false);
    expect(sessionStartedRow.safeParse({ ...started, rulesText: segment }).success).toBe(false);
  });

  it('requires a typed yes on the terminal path used by the CLI entry point', async () => {
    const h = await settingsHome();
    const argv = ['settings', 'set', 'studio', 'safety.operator_segments.add', 'Example'];
    const before = await snapshot(h);
    const questions: string[] = [];
    const terminal = (answer: string) => ({
      isTerminal: true,
      ask: async (question: string) => {
        questions.push(question);
        return answer;
      },
    });
    expect((await h.run(argv, { ...terminal('yes'), isTerminal: false })).code).toBe(1);
    expect((await h.run([...argv, '--yes'], terminal('yes'))).code).toBe(1);
    expect(questions).toEqual([]);
    for (const answer of ['', 'no', 'y']) {
      expect((await h.run(argv, terminal(answer))).code).toBe(1);
    }
    expect(await snapshot(h)).toEqual(before);
    expect((await h.run(argv, terminal('yes'))).code).toBe(0);
    expect(questions).toHaveLength(4);
    expect(questions[0]).toContain('Type yes');
    expect((await safety(h)).operator_segments).toEqual(['Example']);
    expect((await h.audit('studio')).at(-1)?.confirmed_via).toBe('prompt');
  });

  it('safety change needs confirmation', async () => {
    const h = await settingsHome();
    await h.add('other');
    const before = await snapshot(h);
    const other = await snapshot(h, 'other');
    const key = 'safety.operator_segments.add';
    const argv = ['settings', 'set', 'studio', key, 'Small design studios.'];

    // No person at a terminal: refused, and --yes does not stand in for one.
    const refusal = /A person must confirm this in an interactive terminal; --yes does not apply\.\n$/;
    const scripted = await h.run(argv);
    expect(scripted.code).toBe(1);
    expect(scripted.err).toMatch(refusal);
    const withYes = await h.run([...argv, '--yes']);
    expect(withYes.code).toBe(1);
    expect(withYes.err).toMatch(refusal);
    expect(await snapshot(h)).toEqual(before);

    // A person who says no: nothing changes.
    const no = person(false);
    expect((await h.run(argv, no)).err).toBe('error: Cancelled; nothing changed.\n');
    expect(no.asked).toEqual([
      'Change the fixed conversation rules (the safety block); the rules hash changes. Receptionist: studio.',
    ]);
    expect(await snapshot(h)).toEqual(before);

    // The service refuses it on its own too, unless a person confirmed it at the CLI prompt.
    for (const by of [
      CLI,
      { ...CLI, confirmedVia: 'yes-flag' as const },
      { actor: 'operator' as const, via: 'api' as const, confirmedVia: 'prompt' as const },
    ]) {
      const result = await h.service.setSetting(h.home, { slug: slug('studio'), key, value: 'x' }, by);
      expect(result).toEqual({
        ok: false,
        reason:
          'changing safety.operator_segments.add needs a person to confirm it in an interactive terminal; nothing changed.',
      });
    }
    // Over the operations registry (the API and MCP path) no confirmation a script gives will do.
    const confirm = operations.get('settings.set')?.confirm;
    const input = { slug: 'studio', key, value: 'x' };
    expect(confirm?.required(input)).toBe(true);
    expect(confirm && isScriptable(confirm, input)).toBe(false);
    expect(await snapshot(h)).toEqual(before);

    // A value this build cannot store is refused, even when confirmed.
    const asked = person();
    expect((await h.run(['settings', 'set', 'studio', 'safety.rules_version', '2'], asked)).err).toBe(
      'error: safety.rules_version must be 1 (the rules versions this build ships)\n',
    );
    expect((await h.run(['settings', 'set', 'studio', 'safety.operator_segments.remove', '1'], asked)).err).toBe(
      'error: safety.operator_segments.remove must be the number of an operator segment; there are none\n',
    );
    expect((await h.run(['settings', 'set', 'studio', key, '  '], asked)).err).toBe(
      'error: safety.operator_segments.add must be a line of text\n',
    );
    expect(await snapshot(h)).toEqual(before);

    // Confirmed by a person: the change is made on this receptionist only.
    const yes = person();
    expect((await h.run(argv, yes)).code).toBe(0);
    expect(yes.asked).toHaveLength(1);
    expect((await safety(h)).operator_segments).toEqual(['Small design studios.']);
    expect(await snapshot(h, 'other')).toEqual(other);
  });
});
