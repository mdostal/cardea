import { describe, expect, expectTypeOf, it } from 'vitest';
import type {
  Answers,
  DoctorContext,
  DoctorFinding,
  Scope,
  ScopedSecrets,
  ScopeStorage,
  WizardField,
  WizardStep,
} from '../src/index.js';

describe('engine conformance', () => {
  it('shared types are exported from the engine', async () => {
    const field: WizardField = { name: 'api_key', label: 'API key', kind: 'secret', required: true };
    const step: WizardStep = {
      id: 'toy',
      title: 'Toy adapter',
      fields: [field, { name: 'mode', label: 'Mode', kind: 'choice', required: false, choices: ['a', 'b'] }],
      when: (answers) => answers.enabled === true,
      check: (answers) => (answers.mode === 'c' ? 'unknown mode' : undefined),
    };
    const answers: Answers = { enabled: true, mode: 'a' };
    expect(step.when?.(answers)).toBe(true);
    expect(step.check?.({ mode: 'c' })).toBe('unknown mode');

    const ctx: DoctorContext = Object.freeze({
      scopeId: 'r1',
      displayName: 'Front desk',
      dir: '/opt/cardea/r1/adapters/toy.a',
      hasSecret: async (name: string) => name === 'api_key',
      env: () => undefined,
    });
    const findings: DoctorFinding[] = [
      { level: 'ok', message: 'api_key is set' },
      { level: 'fail', message: 'not reachable', fix: 'check the network' },
    ];
    expect(await ctx.hasSecret('api_key')).toBe(true);
    expect(findings.map((finding) => finding.level)).toEqual(['ok', 'fail']);

    // The doctor's view of a receptionist offers no enumeration, registry or other scope.
    expectTypeOf<keyof DoctorContext>().toEqualTypeOf<'scopeId' | 'displayName' | 'dir' | 'hasSecret' | 'env'>();
  });

  it('scope handles expose no registry, resolver or enumeration', () => {
    expectTypeOf<keyof Scope>().toEqualTypeOf<'id' | 'displayName' | 'secrets' | 'dir' | 'storage'>();
    expectTypeOf<keyof ScopedSecrets>().toEqualTypeOf<'get' | 'set' | 'delete'>();
    expectTypeOf<keyof ScopeStorage>().toEqualTypeOf<'get' | 'set' | 'delete'>();
  });
});
