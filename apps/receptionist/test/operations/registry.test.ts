import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';
import { type ZodType, z } from 'zod';
import { listSourceFiles, parseFile } from '../../../../test/support/source-scan.js';
import type { HomePath } from '../../src/home/resolve.js';
import { createOperationContext } from '../../src/operations/context.js';
import { ALL_OPERATIONS, operations } from '../../src/operations/index.js';
import { ConfirmationRequiredError, createOperationRegistry, OperationError } from '../../src/operations/registry.js';
import type { AnyOperation, OperationServices } from '../../src/operations/types.js';
import type { Slug } from '../../src/store/slug.js';
import { unusedSettingsServices } from '../support/settings-stubs.js';

const opsDir = fileURLToPath(new URL('../../src/operations/ops', import.meta.url));
const SECRET_NAME = /token|secret|key|pass|credential/i;
/**
 * Output fields whose name matches SECRET_NAME but which carry no secret, each with its reason.
 * `token.rotate`'s `tokenId` is a short SHA-256 fingerprint of the new token (f3-token-cmds names
 * the field); the token itself is never in the output.
 */
const NOT_SECRET: Record<string, readonly string[]> = {
  // The ways into a meeting that are passed over (PANT-4299).
  'meetings.list': ['passed'],
  'meetings.show': ['passed'],
  // The browsers with a pass for the Google Meet panel, by id, never the pass itself (PANT-4315).
  'meetings.panel.show': ['pass', 'passes'],
  'meetings.panel.withdraw': ['pass'],
  // The commands that ask for a role's missing keys at a terminal (PANT-3395), never a value.
  init: ['key_commands'],
  setup: ['key_commands'],
  'receptionist.add': ['key_commands'],
  'settings.rules.show': ['keys'],
  'memory.account.set': ['key'],
  'memory.account.show': ['key'],
  'token.rotate': ['tokenId'],
  'receptionist.backup': ['requiredSecrets'],
  'receptionist.restore': ['requiredSecrets'],
  'receptionist.remove': ['secretsPurged', 'secretsKept'],
  // The names of the secrets to type in on the server (`<adapter>:<name>`), never a value.
  'where.move': ['secrets_to_enter'],
  'where.receive': ['required_secrets'],
  // The names of the keys to paste again after a move, never a value (PANT-2886).
  'where.show': ['keys'],
  'where.pack': ['keys'],
  'where.unpack': ['keys'],
  // The label of a context item the pipeline sent with its list, never a credential.
  'dispatch.show': ['key'],
  // The same context label, shown on the pre-call cheatsheet of a thread a dispatch started (PANT-2946).
  'inbound.cheatsheet': ['key'],
  // The settings key a suggested rule would change (`answers.never_say`, `sellers.ask_one_pager`), never a value (PANT-3530).
  'rules.learn': ['key'],
  // The install's public VAPID key, which every browser that subscribes to push is given (s12-push).
  'ui.push.key': ['public_key'],
  // Which things to try a test call has to pass, and whether it did: marks, never a password.
  // Whether a read-only token for a private update source is stored, never the token (PANT-3318).
  'update.mode': ['tokenStored'],
  'update.window': ['tokenStored'],
  'update.source': ['tokenStored'],
  'meetings.test_call': ['pass_numbers', 'passed'],
  'meetings.test_call.correct': ['pass_numbers', 'passed'],
  'meetings.test_call.result': ['pass_numbers', 'passed'],
  'meetings.test_calls': ['pass_numbers', 'passed'],
};
const home = '/nonexistent/cardea-home' as HomePath;

function stubServices(overrides: Partial<OperationServices> = {}): OperationServices {
  return {
    initInstance: vi.fn(async (h, input) => ({
      ok: true as const,
      home: h,
      slug: input.answers.slug as Slug,
      created: ['home', 'registry', 'operator token', 'receptionist'] as const,
      existed: [],
    })),
    createReceptionist: vi.fn(async (_h, input) => ({
      ok: true as const,
      slug: input.answers.slug as Slug,
      recovered: false,
    })),
    listReceptionists: vi.fn(async () => [
      { slug: 'studio' as Slug, brand: 'Example Studio', state: 'ready' as const },
      { slug: 'personal' as Slug, brand: 'Example Studio', state: 'blocked' as const },
    ]),
    receptionistStatus: vi.fn(async () => [{ slug: 'studio', brand: 'Example Studio', state: 'ready' as const }]),
    doctor: vi.fn(async () => [{ level: 'ok' as const, message: 'all good' }]),
    rotateOperatorToken: vi.fn(async () => ({ tokenId: 'sha256:000000000000' })),
    listAdapters: vi.fn(async () => ({ capabilities: [], adapters: [] })),
    showAdapter: vi.fn(async () => undefined),
    checkAdapter: vi.fn(async () => ({ ok: false as const, reason: 'not used in this test' })),
    ...unusedSettingsServices,
    settingsWizard: vi.fn(async () => ({ ok: false as const, reason: 'not used in this test' })),
    callRecords: vi.fn(async () => {
      throw new Error('callRecords is not used here');
    }),
    ...overrides,
  };
}

function op(overrides: Partial<AnyOperation>): AnyOperation {
  return {
    name: 'example.op',
    description: 'An example operation.',
    input: z.strictObject({}),
    output: z.strictObject({}),
    surfaces: { cli: true, api: true, mcp: true },
    scopes: ['read'],
    mutates: false,
    handler: async () => ({}),
    ...overrides,
  };
}

/** Every property name anywhere in a schema's JSON Schema form, objects, arrays and unions included. */
function propertyNames(schema: ZodType): string[] {
  const names: string[] = [];
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) node.forEach(walk);
    else if (typeof node === 'object' && node !== null) {
      for (const [key, value] of Object.entries(node)) {
        if ((key === 'properties' || key === 'patternProperties') && typeof value === 'object' && value !== null) {
          names.push(...Object.keys(value));
        }
        walk(value);
      }
    }
  };
  walk(z.toJSONSchema(schema, { io: 'output' }));
  return names;
}

describe('operations registry (B2.17)', () => {
  it('registry refuses duplicates and empty scopes', () => {
    expect(() => createOperationRegistry([op({ name: 'receptionist.add' }), op({ name: 'receptionist.add' })])).toThrow(
      /"receptionist\.add" is registered twice/,
    );
    expect(() => createOperationRegistry([op({ name: 'receptionist.remove', scopes: [] })])).toThrow(
      /"receptionist\.remove" has an empty scope list/,
    );
    expect(() => createOperationRegistry([op({ name: 'x.y', scopes: ['root' as 'read'] })])).toThrow(
      /"x\.y" has an unknown scope "root"/,
    );
    expect(() => createOperationRegistry([op({ name: 'Receptionist Add' })])).toThrow(
      /"Receptionist Add" needs a dotted lower-case name/,
    );
    expect(() => createOperationRegistry([op({ name: 'x.y', description: '' })])).toThrow(/"x\.y" needs a static/);
    expect(() => createOperationRegistry([op({ name: 'x.y', output: {} as ZodType })])).toThrow(/"x\.y" needs Zod/);
    expect(createOperationRegistry([op({ name: 'a.b' }), op({ name: 'a.c' })]).operations).toHaveLength(2);
  });

  it('first operations are registered', () => {
    const names = operations.operations.map((o) => o.name);
    expect(names).toEqual(expect.arrayContaining(['init', 'receptionist.add', 'receptionist.list']));
    expect(new Set(names).size).toBe(names.length);
    for (const o of operations.operations) {
      expect(o.name).toMatch(/^[a-z][a-z0-9_-]*(\.[a-z][a-z0-9_-]*)*$/);
      expect(o.description.trim()).not.toBe('');
      expect(o.input).toBeInstanceOf(z.ZodType);
      expect(o.output).toBeInstanceOf(z.ZodType);
      expect(o.scopes.length).toBeGreaterThan(0);
    }
  });

  it('mutating operations need write or admin and the list needs only read', () => {
    const scopes = (name: string) => operations.get(name)?.scopes ?? [];
    for (const name of ['init', 'receptionist.add']) {
      expect(scopes(name).some((s) => s === 'write' || s === 'admin')).toBe(true);
    }
    expect(scopes('receptionist.list')).toEqual(['read']);
  });

  it('no output schema of the first operations has a field that can carry a secret', () => {
    for (const o of ALL_OPERATIONS) {
      const names = propertyNames(o.output);
      expect(names.length, o.name).toBeGreaterThan(0);
      expect(
        names.filter((n) => SECRET_NAME.test(n) && !(NOT_SECRET[o.name] ?? []).includes(n)),
        o.name,
      ).toEqual([]);
    }
    // The walk itself sees nested fields.
    expect(propertyNames(z.strictObject({ a: z.array(z.strictObject({ apiKey: z.string() })) }))).toContain('apiKey');
  });

  it('operation descriptions are string literals', () => {
    const files = listSourceFiles(opsDir);
    expect(files.length).toBeGreaterThan(0);
    const found: string[] = [];
    const bad: string[] = [];
    for (const file of files) {
      const sf = parseFile(file);
      const visit = (node: ts.Node): void => {
        if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name) && node.name.text === 'description') {
          const init = node.initializer;
          if (ts.isStringLiteral(init) || ts.isNoSubstitutionTemplateLiteral(init)) found.push(init.text);
          else bad.push(`${join('ops', file.slice(opsDir.length))}: ${init.getText(sf)}`);
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }
    expect(bad).toEqual([]);
    for (const o of ALL_OPERATIONS) expect(found).toContain(o.description);
  });
});

describe('invoking an operation through the registry', () => {
  it('parses the input, calls the service with the slug and returns the declared output', async () => {
    const services = stubServices();
    const ctx = createOperationContext({ home, via: 'cli', services });
    const out = await operations.invoke(ctx, 'receptionist.add', {
      slug: 'personal',
      brand: '  Example Studio ',
      blurb: 'Personal calendar.',
    });
    // The service gets the answers document and who runs setup; nothing else.
    expect(services.createReceptionist).toHaveBeenCalledWith(home, {
      answers: { slug: 'personal', brand: 'Example Studio', blurb: 'Personal calendar.' },
      by: { actor: 'operator', via: 'cli' },
    });
    expect(out).toEqual({ slug: 'personal', recovered: false, next: 'cardea receptionist list' });
  });

  it('refuses a bad slug with the fix and never calls the service', async () => {
    const services = stubServices();
    const ctx = createOperationContext({ home, via: 'api', services });
    await expect(operations.invoke(ctx, 'receptionist.add', { slug: '../etc', brand: 'B', blurb: '' })).rejects.toThrow(
      /use 1 to 32 characters/,
    );
    await expect(
      operations.invoke(ctx, 'receptionist.add', { slug: 'ok', brand: 'B', blurb: '', extra: 1 }),
    ).rejects.toThrow();
    expect(services.createReceptionist).not.toHaveBeenCalled();
  });

  it('turns a service failure into an OperationError with its reason', async () => {
    const ctx = createOperationContext({
      home,
      via: 'cli',
      services: stubServices({ initInstance: async () => ({ ok: false, reason: 'the home is not writable; fix X' }) }),
    });
    const call = operations.invoke(ctx, 'init', { receptionist: 'studio', brand: 'Example Studio', blurb: 'b' });
    await expect(call).rejects.toBeInstanceOf(OperationError);
    await expect(call).rejects.toThrow('the home is not writable; fix X');
  });

  it('lists the receptionists, and leaves out what it cannot read', async () => {
    // No registry in this home: the facts of PANT-3747 stay empty and the list still comes.
    const unread = { job: null, audience: null, assistant: null, line_ids: [] };
    const ctx = createOperationContext({ home, via: 'mcp', services: stubServices() });
    expect(await operations.invoke(ctx, 'receptionist.list', {})).toEqual({
      receptionists: [
        { slug: 'studio', brand: 'Example Studio', name: 'studio', named: false, state: 'ready', ...unread },
        { slug: 'personal', brand: 'Example Studio', name: 'personal', named: false, state: 'blocked', ...unread },
      ],
    });
  });

  it('a handler returning an undeclared field fails the output schema', async () => {
    const registry = createOperationRegistry([
      op({ name: 'leaky.op', handler: async () => ({ operatorToken: 'not-a-real-value' }) }),
    ]);
    const ctx = createOperationContext({ home, via: 'api', services: stubServices() });
    await expect(registry.invoke(ctx, 'leaky.op', {})).rejects.toThrow();
  });

  it('enforces a confirmation the operation requires', async () => {
    const handler = vi.fn(async () => ({}));
    const registry = createOperationRegistry([
      op({
        name: 'example.danger',
        scopes: ['admin'],
        input: z.strictObject({ really: z.boolean() }),
        confirm: { required: (i) => i.really, describe: () => 'This changes everything.', scriptable: false },
        handler,
      }),
    ]);
    const ctx = createOperationContext({ home, via: 'api', services: stubServices() });
    await expect(registry.invoke(ctx, 'example.danger', { really: true })).rejects.toBeInstanceOf(
      ConfirmationRequiredError,
    );
    expect(handler).not.toHaveBeenCalled();
    await registry.invoke(ctx, 'example.danger', { really: false });
    await registry.invoke(ctx, 'example.danger', { really: true }, { confirmed: true });
    expect(handler).toHaveBeenCalledTimes(2);
    await expect(registry.invoke(ctx, 'no.such', {})).rejects.toThrow(/no operation "no.such"/);
  });
});
