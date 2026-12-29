import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { untrusted } from '../../src/control/untrusted.js';
import { operations } from '../../src/operations/index.js';
import { createOperationRegistry } from '../../src/operations/registry.js';
import type { AnyOperation } from '../../src/operations/types.js';

function makeOp(name: string, output: z.ZodType): AnyOperation {
  return {
    name,
    description: 'Test operation',
    input: z.strictObject({}),
    output,
    surfaces: { cli: true, api: true, mcp: true },
    scopes: ['read'],
    mutates: false,
    handler: async () => ({}),
  };
}

describe('R0.18 untrusted registry (B6b.16)', () => {
  it('unmarked deny-listed field fails the build', () => {
    const cases: Array<{ name: string; field: string; output: z.ZodType }> = [
      {
        name: 'test.transcript',
        field: 'transcript',
        output: z.strictObject({ transcript: z.string() }),
      },
      {
        name: 'test.caller',
        field: 'caller_name',
        output: z.strictObject({ caller_name: z.string() }),
      },
      {
        name: 'test.memory',
        field: 'memory_entry',
        output: z.strictObject({ memory_entry: z.string() }),
      },
      {
        name: 'test.text',
        field: 'text',
        output: z.strictObject({ text: z.string() }),
      },
      {
        name: 'test.nested',
        field: 'nested.caller_note',
        output: z.strictObject({ nested: z.strictObject({ caller_note: z.string().nullable() }) }),
      },
      {
        name: 'test.array',
        field: 'items[].text',
        output: z.strictObject({ items: z.array(z.strictObject({ text: z.string() })) }),
      },
    ];

    for (const c of cases) {
      expect(() => createOperationRegistry([makeOp(c.name, c.output)])).toThrow(
        new RegExp(`${c.name}.*${c.field.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`),
      );
    }

    // Marking the same fields with untrusted(...) succeeds.
    const valid = createOperationRegistry([
      makeOp(
        'test.marked',
        z.strictObject({
          transcript: untrusted(z.string(), { source: 'party' }),
          caller_name: untrusted(z.string(), { source: 'party' }).nullable(),
          memory_entry: untrusted(z.string(), { source: 'summary' }),
          items: z.array(z.strictObject({ text: untrusted(z.string(), { source: 'party' }) })),
        }),
      ),
    ]);
    expect(valid.untrustedPaths('test.marked')).toEqual([
      { path: 'transcript', source: 'party' },
      { path: 'caller_name', source: 'party' },
      { path: 'memory_entry', source: 'summary' },
      { path: 'items[].text', source: 'party' },
    ]);
  });

  it('registry lists the untrusted paths', () => {
    expect(operations.untrustedPaths('receptionist.list')).toEqual([
      { path: 'receptionists[].brand', source: 'operator' },
      { path: 'receptionists[].name', source: 'operator' },
      { path: 'receptionists[].assistant.name', source: 'operator' },
    ]);
    expect(operations.untrustedPaths('status.get')).toEqual([{ path: 'receptionists[].brand', source: 'operator' }]);
    expect(operations.untrustedPaths('calls.show')).toContainEqual({ path: 'call.summary', source: 'summary' });
    expect(operations.untrustedPaths('calls.show')).toContainEqual({ path: 'call.transcript[].text', source: 'party' });
    expect(operations.untrustedPaths('messages.list')).toContainEqual({
      path: 'messages[].caller_name',
      source: 'party',
    });
    expect(operations.untrustedPaths('talk.start')).toEqual([{ path: 'opening_line', source: 'assistant' }]);
    expect(operations.untrustedPaths('talk.say')).toEqual([{ path: 'replies', source: 'assistant' }]);
    expect(operations.untrustedPaths('unknown.op')).toEqual([]);
  });
});
