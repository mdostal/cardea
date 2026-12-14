// J3.38: the ten meetings operations are on the CLI and the operator API, each in its class of
// meetings plan 4.10. Approving, joining and opening are not MCP tools, each for a written reason.
import { describe, expect, it } from 'vitest';
import { EXCLUSIONS } from '../../src/control/exclusions.js';
import { createMcpServer } from '../../src/control/mcp/server.js';
import { COMMAND_EXCLUSIONS } from '../../src/operations/exclusions.js';
import { operations } from '../../src/operations/index.js';
import { isScriptable } from '../../src/operations/registry.js';
import type { OperationServices } from '../../src/operations/types.js';
import { makeHome } from '../store/fixtures.js';

const ONE = { slug: 'studio', id: 'meeting-1' };
const JOINER = { slug: 'studio', adapter: 'channel.test-meet' };
const JOIN = { slug: 'studio', way_in: 'https://example.zoom.us/j/00000000000' };
/** Plan 4.10: the class, the scope, whether it is an MCP tool, and an input. */
const PLAN = [
  ['meetings.list', 'read', 'read', true, { slug: 'studio' }],
  ['meetings.show', 'read', 'read', true, ONE],
  ['meetings.approve', 'confirmed', 'write', false, ONE],
  ['meetings.decline', 'confirmed', 'write', true, ONE],
  ['meetings.join', 'confirmed', 'write', false, JOIN],
  ['meetings.leave', 'plain', 'write', true, ONE],
  ['meetings.open', 'read', 'read_sensitive', false, ONE],
  ['meetings.joiners.add', 'approval_required', 'admin', true, JOINER],
  ['meetings.joiners.remove', 'confirmed', 'admin', true, JOINER],
  ['meetings.sync', 'plain', 'write', true, { slug: 'studio' }],
] as const;

const classOf = (name: string, input: Record<string, unknown>): string => {
  const op = operations.get(name);
  if (op === undefined) return 'missing';
  if (op.class === 'approval_required') return op.class;
  if (op.approvalRequiredWhen !== undefined) return 'conditional';
  if (op.confirm !== undefined) return isScriptable(op.confirm, input) ? 'confirmed' : 'a person only';
  return op.mutates ? 'plain' : 'read';
};

describe('meetings operations (J3.38)', () => {
  it('every operation on every surface it belongs to', async () => {
    const mine = operations.operations.filter((op) => op.name.startsWith('meetings.'));
    expect(mine.map((op) => op.name)).toEqual(PLAN.map(([name]) => name));
    for (const [name, kind, scope, onMcp, input] of PLAN) {
      const op = operations.get(name);
      expect(classOf(name, input), name).toBe(kind);
      expect(op, name).toMatchObject({
        surfaces: { cli: true, api: true, mcp: onMcp },
        scopes: [scope],
        slugArg: 'slug',
      });
      expect(op?.confirm?.describe(input as never) ?? '', name).not.toContain('00000000000');
    }

    const services = {} as OperationServices;
    const full = createMcpServer(operations, { home: makeHome(), services }, { scope: 'full' });
    const reading = createMcpServer(operations, { home: makeHome(), services });
    const names = (server: typeof full) =>
      server.operations.map((op) => op.name).filter((name) => name.startsWith('meetings.'));
    try {
      expect(names(full)).toEqual(PLAN.filter(([, , , onMcp]) => onMcp).map(([name]) => name));
      expect(names(reading)).toEqual(['meetings.list', 'meetings.show']);
    } finally {
      await full.close();
      await reading.close();
    }

    const excluded = EXCLUSIONS.filter((entry) => entry.name.startsWith('meetings'));
    expect(excluded.map(({ name, cli, api, mcp }) => ({ name, cli, api, mcp }))).toEqual(
      ['meetings.approve', 'meetings.join', 'meetings.open'].map((name) => ({
        name,
        cli: true,
        api: true,
        mcp: false,
      })),
    );
    for (const { name, why_not_mcp } of excluded) expect(why_not_mcp, name).toContain('a misled AI client could');
    expect(COMMAND_EXCLUSIONS.filter((entry) => entry.command.startsWith('meetings'))).toEqual([]);
  });
});
