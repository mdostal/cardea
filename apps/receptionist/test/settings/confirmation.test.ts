import { describe, expect, it } from 'vitest';
import { slug } from '../store/fixtures.js';
import { CLI, OS_USER, settingsHome, snapshot } from './helpers.js';

const document = async (h: Awaited<ReturnType<typeof settingsHome>>) =>
  (await h.stored('studio')).document as {
    level: string;
    response_rules: { may_respond: boolean };
    adapters: Record<string, { id: string } | null>;
  };

describe('R0.15 settings: confirmation (B5.3, B5.15)', () => {
  it('raising level or may_respond needs confirmation', async () => {
    const h = await settingsHome();
    const before = await snapshot(h);

    // No --yes and nobody at a prompt: refused, naming what would happen.
    const level = await h.run(['settings', 'set', 'studio', 'level', 'responding']);
    expect(level.code).toBe(1);
    expect(level.err).toBe(
      'error: Raise the level to responding: the receptionist can then be allowed to talk with callers. ' +
        'Receptionist: studio. Re-run with --yes to confirm.\n',
    );
    const respond = await h.run(['settings', 'set', 'studio', 'response_rules.may_respond', 'true']);
    expect(respond.code).toBe(1);
    expect(respond.err).toMatch(/^error: Let the receptionist respond to callers on its own\. .*--yes does not apply/);
    // A person who says no at the prompt.
    const declined = await h.run(['settings', 'set', 'studio', 'level', 'responding'], { confirm: async () => false });
    expect(declined.err).toBe('error: Cancelled; nothing changed.\n');
    // The service refuses too when a caller skips the operation's check: the limit is in code, not in the surface.
    expect(
      await h.service.setSetting(h.home, { slug: slug('studio'), key: 'level', value: 'responding' }, CLI),
    ).toEqual({
      ok: false,
      reason: 'raising level needs a confirmation from a person or --yes; nothing changed.',
    });
    expect(
      await h.service.setSetting(
        h.home,
        { slug: slug('studio'), key: 'response_rules.may_respond', value: 'true' },
        CLI,
      ),
    ).toEqual({
      ok: false,
      reason:
        'changing response_rules.may_respond needs a person to confirm it in an interactive terminal; nothing changed.',
    });
    expect(await snapshot(h)).toEqual(before);

    // With a confirmation both go through, and the row says how it was given.
    const asked: string[] = [];
    const prompted = await h.run(['settings', 'set', 'studio', 'level', 'responding'], {
      confirm: async (description) => {
        asked.push(description);
        return true;
      },
    });
    expect(prompted.code).toBe(0);
    expect(asked).toEqual([
      'Raise the level to responding: the receptionist can then be allowed to talk with callers. Receptionist: studio.',
    ]);
    expect(
      (await h.run(['settings', 'set', 'studio', 'response_rules.may_respond', 'true'], { confirm: async () => true }))
        .code,
    ).toBe(0);
    expect(await document(h)).toMatchObject({ level: 'responding', response_rules: { may_respond: true } });
    expect((await h.audit('studio')).filter((row) => row.seeded === null)).toEqual([
      expect.objectContaining({
        setting_key: 'level',
        from_value: 'basic',
        to_value: 'responding',
        confirmed_via: 'prompt',
      }),
      expect.objectContaining({
        setting_key: 'response_rules.may_respond',
        from_value: 'false',
        to_value: 'true',
        confirmed_via: 'prompt',
      }),
    ]);

    // Lowering needs no confirmation and records none.
    expect((await h.run(['settings', 'set', 'studio', 'level', 'basic'])).code).toBe(0);
    expect((await h.run(['settings', 'set', 'studio', 'response_rules.may_respond', 'false'])).code).toBe(0);
    expect((await h.audit('studio')).slice(-2).map((row) => row.confirmed_via)).toEqual([null, null]);
  });

  it('adapter change names data at rest and new writes', async () => {
    const h = await settingsHome();
    expect((await document(h)).adapters.memory).toEqual({ id: 'memory.builtin', settings: {} });
    const before = await snapshot(h);
    const statement =
      'Change the memory adapter of studio to memory.other: the data of the adapter in use until now stays at rest ' +
      'where it is and is not read, and the new adapter receives all writes from now on. After this swap, new call ' +
      "summaries per contact, contacts, and account records will be stored in memory.other (outside Cardea's own " +
      "database), while public knowledge and call records stay in Cardea's database.";

    // Without a confirmation nothing changes.
    const refused = await h.run(['settings', 'adapter', 'studio', 'memory', 'memory.other']);
    expect(refused.code).toBe(1);
    expect(refused.err).toBe(`error: ${statement} Re-run with --yes to confirm.\n`);
    const asked: string[] = [];
    const declined = await h.run(['settings', 'adapter', 'studio', 'memory', 'memory.other'], {
      confirm: async (description) => {
        asked.push(description);
        return false;
      },
    });
    expect(asked).toEqual([statement]);
    expect(declined.err).toBe('error: Cancelled; nothing changed.\n');
    expect(
      await h.service.setAdapter(h.home, { slug: slug('studio'), capability: 'memory', adapter: 'memory.other' }, CLI),
    ).toEqual({
      ok: false,
      reason: 'changing the memory adapter needs a confirmation from a person or --yes; nothing changed.',
    });
    expect(await snapshot(h)).toEqual(before);

    // A person who agrees at the prompt: the change is made and recorded as confirmed by prompt.
    const agreed = await h.run(['settings', 'adapter', 'studio', 'memory', 'memory.other'], {
      confirm: async () => true,
    });
    expect(agreed.code).toBe(0);
    expect((await document(h)).adapters.memory).toEqual({ id: 'memory.other', settings: {} });
    expect((await h.audit('studio')).at(-1)).toEqual({
      kind: 'adapter_changed',
      actor: 'operator',
      setting_key: 'adapters.memory',
      from_value: 'memory.builtin',
      to_value: 'memory.other',
      surface: 'cli',
      os_user: OS_USER,
      confirmed_via: 'prompt',
      seeded: null,
    });
  });

  it('yes flag is recorded in the audit row', async () => {
    const h = await settingsHome();
    const changed = await h.run(['settings', 'adapter', 'studio', 'memory', 'memory.other', '--yes', '--json']);
    expect(changed.code).toBe(0);
    expect(JSON.parse(changed.out)).toEqual({
      receptionist: 'studio',
      setting: 'adapters.memory',
      changed: true,
      revision: 2,
      next: 'cardea settings show studio',
    });
    // Taking the adapter away is a change of adapter too.
    expect((await h.run(['settings', 'adapter', 'studio', 'memory', 'none', '--yes'])).code).toBe(0);
    expect((await document(h)).adapters.memory).toBeNull();

    expect((await h.audit('studio')).filter((row) => row.seeded === null)).toEqual([
      expect.objectContaining({ from_value: 'memory.builtin', to_value: 'memory.other', confirmed_via: 'yes-flag' }),
      expect.objectContaining({ from_value: 'memory.other', to_value: 'none', confirmed_via: 'yes-flag' }),
    ]);

    // The same choice again changes nothing and writes no row.
    const again = await h.run(['settings', 'adapter', 'studio', 'memory', 'none', '--yes', '--json']);
    expect(JSON.parse(again.out)).toMatchObject({ changed: false, revision: 3 });
    expect((await h.audit('studio')).filter((row) => row.seeded === null)).toHaveLength(2);
  });
});
