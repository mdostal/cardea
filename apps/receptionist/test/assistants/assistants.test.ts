// PANT-3333 (D108): assistants (who) and roles (what). The pairing rules, the store with the derived
// assistant every existing receptionist keeps, what wearing an assistant changes, and the operations at the
// terminal and over the API, including the wall-crossing change that needs a person (D41).
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { type RolePairing, resolvePairing, wallCrossings } from '../../src/assistants/model.js';
import {
  AssistantsError,
  assistantForCall,
  readAssistants,
  removeAssistant,
  writeAssistant,
  writePairing,
} from '../../src/assistants/store.js';
import { wearAssistant } from '../../src/assistants/wear.js';
import { defaultCharacterDir } from '../../src/character/default.js';
import { importCharacterFromFolder } from '../../src/character/store.js';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { createTerminalApprovals } from '../../src/control/approvals/terminal.js';
import { registerBearerAuth } from '../../src/http/auth.js';
import { createOperationContext } from '../../src/operations/context.js';
import { operations } from '../../src/operations/index.js';
import { assistantsListOperation } from '../../src/operations/ops/assistants.js';
import { bindOperations, ForbiddenOperationError } from '../../src/operations/registry.js';
import type { OperationContext, OperationServices } from '../../src/operations/types.js';
import { defaultGreeting } from '../../src/screening/config.js';
import { baseConfig } from '../screening/fixtures.js';
import { settingsHome } from '../settings/helpers.js';

const person = { confirm: async () => true };
/** Puts the bundled default character (library id `default`) on `slug`'s own assistant. */
const wearDefault = (home: string, slug: string) =>
  importCharacterFromFolder(home as never, slug, defaultCharacterDir(), { adapter: 'default', source: 'default' });
const atTerminal = {
  ...person,
  isTerminal: true,
  ask: async (text: string) => /^Type "(.+?)"/.exec(text)?.[1] ?? 'yes',
};

const pairing = (
  role: string,
  audience: RolePairing['audience'],
  def: string,
  allowed: string[] = [],
): RolePairing => ({
  role,
  audience,
  defaultAssistant: def,
  allowed,
  derived: false,
});

describe('pairing rules', () => {
  it('answers with the default unless what brought the call names an allowed assistant', () => {
    const p = pairing('studio', 'outside', 'ada', ['bo']);
    expect(resolvePairing(p)).toEqual({ assistant: 'ada', refused: false });
    expect(resolvePairing(p, 'bo')).toEqual({ assistant: 'bo', refused: false });
    expect(resolvePairing(p, 'cy')).toEqual({ assistant: 'ada', refused: true, requested: 'cy' });
  });

  it('finds the assistants a change would put on both sides of the wall', () => {
    const all = [pairing('studio', 'outside', 'ada'), pairing('team', 'inside', 'bo')];
    expect(wallCrossings(pairing('team', 'inside', 'bo'), all)).toEqual([]);
    expect(wallCrossings(pairing('team', 'inside', 'bo', ['ada']), all)).toEqual(['ada']);
    expect(wallCrossings(pairing('studio', 'outside', 'bo'), all)).toEqual(['bo']);
    // Two outside roles sharing one assistant cross nothing.
    expect(wallCrossings(pairing('desk', 'outside', 'ada'), all)).toEqual([]);
  });
});

describe('the store', () => {
  it('keeps an existing receptionist answering as it did: its name and character, locked to it', async () => {
    const h = await settingsHome();
    wearDefault(h.home, 'studio');
    const state = await readAssistants(h.home);
    expect(state.assistants).toEqual([
      { slug: 'studio', name: 'Example Studio', personality: {}, character: 'default', derived: true },
    ]);
    expect(state.pairings).toEqual([
      { role: 'studio', audience: 'outside', defaultAssistant: 'studio', allowed: [], derived: true },
    ]);
    // Nothing to wear: the call runs exactly as before.
    expect(await assistantForCall(h.home, 'studio')).toBeUndefined();
  });

  it('pairs a role, refuses an assistant it does not allow, and keeps an assistant in use', async () => {
    const h = await settingsHome();
    wearDefault(h.home, 'studio');
    await writeAssistant(h.home, { slug: 'ada', name: 'Ada', personality: { tone: 'warm' }, character: 'default' });
    await writeAssistant(h.home, { slug: 'bo', name: 'Bo', personality: {}, character: null });
    await writePairing(h.home, { role: 'studio', audience: 'outside', defaultAssistant: 'ada', allowed: [] });

    expect((await assistantForCall(h.home, 'studio'))?.assistant.name).toBe('Ada');
    const refused = await assistantForCall(h.home, 'studio', 'bo');
    expect(refused?.assistant.slug).toBe('ada');
    expect(refused?.refused).toBe('bo');
    // The derived assistant goes once no role names it.
    expect((await readAssistants(h.home)).assistants.map((a) => a.slug)).toEqual(['ada', 'bo']);

    await expect(removeAssistant(h.home, 'ada')).rejects.toMatchObject({ code: 'in_use' });
    await removeAssistant(h.home, 'bo');
    await expect(
      writePairing(h.home, { role: 'studio', audience: 'outside', defaultAssistant: 'bo', allowed: [] }),
    ).rejects.toBeInstanceOf(AssistantsError);
    await expect(
      writePairing(h.home, { role: 'nobody', audience: 'outside', defaultAssistant: 'ada', allowed: [] }),
    ).rejects.toMatchObject({ code: 'unknown_role' });
  });
});

describe('wearing an assistant', () => {
  it('changes only the name and manner, never what the role asks, knows or forwards', () => {
    const role = {
      ...baseConfig(),
      persona: { role: 'front desk of a design studio', tone: 'formal', bio: 'Studio receptionist.' },
    };
    const worn = wearAssistant(role, { name: 'Ada', personality: { tone: 'warm and brief' } });
    expect(worn.assistantName).toBe('Ada');
    // The caller still hears whom the role answers for.
    expect(worn.receptionistName).toBe(role.receptionistName);
    expect(worn.persona).toEqual({ role: 'front desk of a design studio', tone: 'warm and brief' });
    expect(worn.characterPersona).toEqual({ tone: 'warm and brief' });
    const { assistantName: _a, greeting: _b, persona: _c, characterPersona: _d, ...rest } = worn;
    const { greeting: _f, persona: _g, characterPersona: _h, ...roleRest } = role;
    expect(rest).toEqual(roleRest);
  });

  it('renames a default greeting and keeps a written one', () => {
    const role = { ...baseConfig(), greeting: defaultGreeting(baseConfig().receptionistName) };
    const brand = role.receptionistName;
    expect(wearAssistant(role, { name: 'Ada', personality: {} }).greeting).toBe(
      `Hello, this is Ada with ${brand}. Who am I speaking with?`,
    );
    // An assistant named like the business adds nothing.
    expect(wearAssistant(role, { name: brand, personality: {} })).toEqual(role);
    const written = { ...baseConfig(), greeting: 'Studio line, how can we help?' };
    expect(wearAssistant(written, { name: 'Ada', personality: {} }).greeting).toBe('Studio line, how can we help?');
  });
});

describe('the operations', () => {
  it('sets up in order with one assistant for all roles or one each', async () => {
    const h = await settingsHome();
    await h.add('desk');
    const run = async (...argv: string[]) => {
      const r = await h.run(argv, person);
      expect(r.err, argv.join(' ')).toBe('');
      return r.out;
    };
    expect(await run('roles', 'templates')).toContain('internal-assistant');
    // One each.
    await run('assistants', 'set', 'ada', '--name', 'Ada');
    wearDefault(h.home, 'desk');
    await run('assistants', 'set', 'bo', '--name', 'Bo', '--character', 'default');
    await run('roles', 'assign', 'studio', '--audience', 'outside', '--default', 'ada');
    await run('roles', 'assign', 'desk', '--audience', 'outside', '--default', 'bo');
    expect((await assistantForCall(h.home, 'desk'))?.assistant.name).toBe('Bo');
    // One for all: two outside roles may share without a warning.
    const shared = await run('roles', 'assign', 'desk', '--audience', 'outside', '--default', 'ada', '--allow', 'bo');
    expect(shared).toContain('warning: -');
    expect((await assistantForCall(h.home, 'desk'))?.assistant.name).toBe('Ada');
    expect(await run('roles', 'show')).toMatch(/desk +outside +ada/);
    expect(await run('assistants', 'list')).toContain('Bo');
  });

  it('puts one assistant on both sides of the wall only with a person at the terminal', async () => {
    const h = await settingsHome();
    await h.add('team');
    // Who callers hear is confirmed by a person, never by a script (D41).
    expect((await h.run(['assistants', 'set', 'ada', '--name', 'Ada', '--yes'])).code).toBe(1);
    expect((await h.run(['assistants', 'set', 'ada', '--name', 'Ada'], person)).err).toBe('');
    expect((await h.run(['roles', 'assign', 'studio', '--audience', 'outside', '--default', 'ada', '--yes'])).err).toBe(
      '',
    );
    const crossing = ['roles', 'assign', 'team', '--audience', 'inside', '--default', 'ada'];

    // Scripted --yes does not apply.
    const scripted = await h.run([...crossing, '--yes']);
    expect(scripted.code).not.toBe(0);
    expect(scripted.err).toMatch(/--yes does not apply/);
    expect((await readAssistants(h.home)).pairings.find((p) => p.role === 'team')?.derived).toBe(true);

    // Over the API it is only stored as a pending approval.
    const services = {} as OperationServices;
    const approvals = createTerminalApprovals({ home: h.home, ops: operations, services });
    const app = Fastify();
    try {
      registerBearerAuth(app, { readToken: async () => 'test-token', open: [] });
      await app.register(createApiPlugin(operations, { home: h.home, services, approvals }));
      const payload = { role: 'team', audience: 'inside', default_assistant: 'ada' };
      const preview = await app.inject({
        method: 'POST',
        url: '/api/v1/operations/roles.assign',
        headers: { authorization: 'Bearer test-token' },
        payload,
      });
      const confirm = (preview.json() as { error?: { message: string } }).error?.message.match(/"(.+?)"/)?.[1];
      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/operations/roles.assign',
        headers: { authorization: 'Bearer test-token' },
        payload: confirm === undefined ? payload : { ...payload, confirm },
      });
      expect(response.statusCode, response.body).toBe(202);
      const [pending] = await approvals.list();
      expect(pending?.summary).toBe('Have Ada answer for Example Studio, for your own people.');
      expect((await readAssistants(h.home)).pairings.find((p) => p.role === 'team')?.derived).toBe(true);

      // A person approves at the terminal: the change applies.
      const approved = await h.run(['approve', response.json().data.pending_approval.id], atTerminal);
      expect(approved.err).toBe('');
      expect((await readAssistants(h.home)).pairings.find((p) => p.role === 'team')).toMatchObject({
        audience: 'inside',
        defaultAssistant: 'ada',
      });
    } finally {
      await app.close();
    }

    // A person confirming at the prompt applies it directly.
    expect((await h.run(['roles', 'assign', 'team', '--audience', 'inside', '--default', 'ada'], person)).err).toBe('');
  });

  it('lists for a token limited to some receptionists only the assistants their roles hold (PANT-3379)', async () => {
    const h = await settingsHome();
    await h.add('desk');
    wearDefault(h.home, 'studio');
    await writeAssistant(h.home, { slug: 'ada', name: 'Ada', personality: {}, character: 'default' });
    await writeAssistant(h.home, { slug: 'bo', name: 'Bo', personality: {}, character: 'default' });
    await writePairing(h.home, { role: 'studio', audience: 'outside', defaultAssistant: 'ada', allowed: [] });
    await writePairing(h.home, { role: 'desk', audience: 'outside', defaultAssistant: 'bo', allowed: ['ada'] });
    const list = (receptionists?: string[]) =>
      assistantsListOperation.handler({ home: h.home, receptionists } as unknown as OperationContext, {});

    const all = await list();
    expect(all.assistants.map((a) => a.slug)).toEqual(['ada', 'bo']);
    const studio = await list(['studio']);
    expect(studio.assistants.map((a) => [a.slug, a.roles.map((r) => r.role)])).toEqual([['ada', ['studio']]]);
    const desk = await list(['desk']);
    expect(desk.assistants.map((a) => [a.slug, a.roles.map((r) => r.role)])).toEqual([
      ['ada', ['desk']],
      ['bo', ['desk']],
    ]);
    expect((await list([])).assistants).toEqual([]);
  });

  it('a token limited to some receptionists reads only its own roles and asks only for them (PANT-3388)', async () => {
    const h = await settingsHome();
    await h.add('team');
    expect((await h.run(['assistants', 'set', 'ada', '--name', 'Ada'], person)).err).toBe('');
    expect((await h.run(['roles', 'assign', 'team', '--audience', 'inside', '--default', 'ada'], person)).err).toBe('');

    const services = {} as OperationServices;
    const ctx = createOperationContext({ home: h.home, services, via: 'api', scopes: ['read', 'write'] });
    const bound = bindOperations(operations, {
      id: 'tok_studio',
      scopes: ['read', 'write'],
      receptionists: ['studio'],
    });

    const shown = (await bound.invoke(ctx, 'roles.show', {})) as { roles: { role: string }[] };
    expect(shown.roles.map((r) => r.role)).toEqual(['studio']);
    const listed = (await bound.invoke(ctx, 'assistants.list', {})) as {
      assistants: { slug: string; roles: { role: string }[] }[];
    };
    // Another receptionist's assistants stay out, stored or not (PANT-3379).
    expect(listed.assistants.map((a) => a.slug).sort()).toEqual(['studio']);
    expect(listed.assistants.flatMap((a) => a.roles.map((r) => r.role))).toEqual(['studio']);
    const compared = (await bound.invoke(ctx, 'assistants.compare', {})) as { roles: { role: string }[] };
    expect(compared.roles.map((r) => r.role)).toEqual(['studio']);
    await expect(bound.invoke(ctx, 'assistants.compare', { role: 'team' })).rejects.toThrow(/not a receptionist/);
    await expect(
      bound.invoke(ctx, 'roles.assign', { role: 'team', audience: 'inside', default_assistant: 'studio' }),
    ).rejects.toThrow(ForbiddenOperationError);
  });
});
