// UI.61: `calls.recording.start` is a confirmed write on the CLI and the API, not an MCP tool, and
// not one of the operations that wait for approval.
import { describe, expect, it } from 'vitest';
import { EXCLUSIONS } from '../../src/control/exclusions.js';
import { operations } from '../../src/operations/index.js';
import { approvalRequiredList } from '../../src/operations/registry.js';

const op = (name: string) => {
  const found = operations.get(name);
  if (found === undefined) throw new Error(`no operation ${name}`);
  return found;
};

describe('the recording operations of a live call (UI.61)', () => {
  it('start is confirmed, not approval-required', () => {
    const start = op('calls.recording.start');
    const input = { slug: 'studio', session_id: 'call-1' };
    expect(start.surfaces).toEqual({ cli: true, api: true, mcp: false });
    expect(start.scopes).toEqual(['write']);
    expect(start.mutates).toBe(true);
    expect(start.confirm?.required(input)).toBe(true);
    expect(start.confirm?.describe(input)).toMatch(/hears the recording announcement first/);
    expect(approvalRequiredList(operations).map((entry) => entry.operation)).not.toContain('calls.recording.start');
    expect(EXCLUSIONS.find((entry) => entry.name === 'calls.recording.start')?.why_not_mcp).toBeTruthy();
    // Nothing but the call is chosen by whoever asks: no way to leave the announcement out.
    expect(start.input.safeParse({ ...input, announce: false }).success).toBe(false);
    // The stop stays on all three surfaces.
    expect(op('calls.recording.stop').surfaces).toEqual({ cli: true, api: true, mcp: true });
  });
});
