// S12.03 (s12-phone-pairing, D27, D41, D92): one pairing model. A phone is a browser session; it signs
// in with the code `cardea ui pair` prints at the terminal. There is no `devices.*` operation, the
// pairing command is terminal only by its written exclusion, and no API or MCP operation takes or
// returns a pairing code.
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { BROWSER_OPERATIONS } from '../../src/control/ui/browser-operations.js';
import { COMMAND_EXCLUSIONS } from '../../src/operations/exclusions.js';
import { operations } from '../../src/operations/index.js';

/** Every property name anywhere in a JSON schema. */
function propertyNames(schema: unknown, into: Set<string> = new Set()): Set<string> {
  if (Array.isArray(schema)) {
    for (const item of schema) propertyNames(item, into);
  } else if (typeof schema === 'object' && schema !== null) {
    const node = schema as Record<string, unknown>;
    if (typeof node.properties === 'object' && node.properties !== null) {
      for (const key of Object.keys(node.properties)) into.add(key);
    }
    for (const value of Object.values(node)) propertyNames(value, into);
  }
  return into;
}

function jsonSchema(schema: z.ZodType): unknown {
  return z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' });
}

describe('S12.03 one pairing model', () => {
  it('has no devices.* operation and no pairing operation on any surface', () => {
    const names = operations.operations.map((op) => op.name);
    expect(names.filter((name) => name.startsWith('devices.') || name.startsWith('device.'))).toEqual([]);
    expect(names.filter((name) => /pair/i.test(name))).toEqual([]);
    expect(Object.keys(BROWSER_OPERATIONS).filter((name) => /^devices?\.|pair/i.test(name))).toEqual([]);
  });

  it('`ui pair` is terminal only, by its written exclusion', () => {
    const exclusion = COMMAND_EXCLUSIONS.find((e) => e.command === 'ui pair');
    expect(exclusion).toBeDefined();
    expect(exclusion?.reason).toMatch(/API/);
    expect(exclusion?.reason).toMatch(/MCP/);
    expect(operations.get('ui.pair')).toBeUndefined();
  });

  it('no API or MCP operation accepts or returns a pairing code', () => {
    const offending: string[] = [];
    for (const op of operations.operations) {
      if (!op.surfaces.api && !op.surfaces.mcp) continue;
      for (const [side, schema] of [
        ['input', op.input],
        ['output', op.output],
      ] as const) {
        for (const key of propertyNames(jsonSchema(schema as z.ZodType))) {
          if (/pair/i.test(key)) offending.push(`${op.name} ${side}.${key}`);
        }
      }
    }
    expect(offending).toEqual([]);
  });

  it('the session list shows device, installed and push, never a code, token or subscription', () => {
    const list = operations.get('ui.sessions.list');
    expect(list?.surfaces).toEqual({ cli: true, api: true, mcp: true });
    const keys = propertyNames(jsonSchema(list?.output as z.ZodType));
    expect([...keys].sort()).toEqual(
      [
        'created_at',
        'device',
        'expires_at',
        'id',
        'install',
        'installed',
        'push',
        'receptionists',
        'scopes',
        'sessions',
      ].sort(),
    );
  });
});
