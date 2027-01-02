import { describe, expect, it } from 'vitest';
import { createActionGate, createScreeningPolicy, parseScreeningConfig } from '../../src/screening/index.js';
import { baseInput } from './fixtures.js';

describe('no forward target', () => {
  it('no target means message only', () => {
    const config = parseScreeningConfig({ ...baseInput(), forwardTargets: [] });
    const gate = createActionGate(config);
    for (const targetId of ['studio-desk', 'anyone', '+13125550123']) {
      const result = gate.check({ type: 'forward', targetId }, { name: 'Alex Example', company: 'Example Ltd' });
      expect(result.action.type).toBe('take_message');
    }

    const text = createScreeningPolicy(config).rules().text;
    expect(text).not.toMatch(/forward/i);
    expect(text).not.toMatch(/targetId|Targets \(id/);
    expect(text).toMatch(/take a message/);
  });
});
