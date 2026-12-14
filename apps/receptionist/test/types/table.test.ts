// M5.69: every receptionist type in TYPE_IDS has a row in TYPE_BEHAVIOUR.
import { describe, expect, it } from 'vitest';
import { TYPE_IDS, type TypeId } from '../../src/settings/schema.js';
import { behaviourOf, TYPE_BEHAVIOUR, type TypeBehaviour } from '../../src/types/behaviour.js';

describe('M5.69 receptionist type behaviour table', () => {
  it('every type has a behaviour', () => {
    const tableKeys = Object.keys(TYPE_BEHAVIOUR).sort();
    const enumKeys = [...TYPE_IDS].sort();
    expect(tableKeys).toEqual(enumKeys);

    for (const id of TYPE_IDS) {
      const row: TypeBehaviour = behaviourOf(id);
      expect(row.type).toBe(id);
      expect(['none', 'public', 'account']).toContain(row.knowledge);
    }

    expect(behaviourOf('incoming-calls').knowledge).toBe('none');
    expect(behaviourOf('full').knowledge).toBe('public');
    expect(behaviourOf('internal-call-centre').knowledge).toBe('account');

    // Type-level exhaustiveness check: Record<TypeId, TypeBehaviour> fails tsc if a fourth type is added without a row.
    const exhaustive: Readonly<Record<TypeId, TypeBehaviour>> = TYPE_BEHAVIOUR;
    expect(Object.keys(exhaustive).length).toBe(TYPE_IDS.length);
  });
});
