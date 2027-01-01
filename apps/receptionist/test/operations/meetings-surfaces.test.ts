// J3.38: the meetings operations are on the CLI and the operator API, each in its class of meetings
// plan 4.10, with the chat operations of PANT-2758. Approving, joining and opening are not MCP tools, each for a written reason.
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
/** A chat whose words must never be in a confirmation. */
const CHAT = {
  slug: 'studio',
  chat: { name: 'chat.txt', text: 'Ada Example\n10:00 AM\n00000000000' },
  meeting: 'meeting-1',
};
/** Plan 4.10: the class, the scope, whether it is an MCP tool, and an input. */
const PLAN = [
  ['meetings.list', 'read', 'read', true, { slug: 'studio' }],
  ['meetings.show', 'read', 'read', true, ONE],
  ['meetings.approve', 'confirmed', 'write', true, ONE],
  ['meetings.decline', 'confirmed', 'write', false, ONE],
  ['meetings.join', 'confirmed', 'write', true, JOIN],
  ['meetings.admit', 'confirmed', 'write', false, { ...ONE, name: 'Guest' }],
  ['meetings.tool', 'confirmed', 'write', true, { ...ONE, action: 'end_for_all' }],
  ['meetings.here', 'plain', 'write', true, ONE],
  ['meetings.leave', 'plain', 'write', false, ONE],
  ['meetings.open', 'read', 'read_sensitive', false, ONE],
  ['meetings.joiners.add', 'approval_required', 'admin', true, JOINER],
  ['meetings.joiners.remove', 'confirmed', 'admin', true, JOINER],
  ['meetings.joiners.status', 'read', 'read', true, { slug: 'studio' }],
  ['meetings.joiners.sign_in', 'approval_required', 'admin', true, { slug: 'studio' }],
  // The ways into each service's meetings (PANT-4311): a new order is the protected setting.
  ['meetings.ways', 'read', 'read', true, { slug: 'studio' }],
  // Test calls with a brief (PANT-3288): an AI client cannot go ahead, and what it books is held.
  ['meetings.test_call', 'plain', 'write', true, { slug: 'studio', start: '2026-01-05T10:00:00Z' }],
  ['meetings.test_calls', 'read', 'read', true, { slug: 'studio' }],
  ['meetings.test_call.result', 'plain', ['read_sensitive', 'write'], true, { slug: 'studio', call_id: 'call-1' }],
  ['meetings.test_call.correct', 'plain', 'write', true, { slug: 'studio', brief: 'b-1', item: 'human' }],
  ['meetings.chat.import', 'confirmed', 'write', true, CHAT],
  ['meetings.chat.list', 'read', 'read', true, ONE],
  ['meetings.chat.live', 'plain', 'write', true, ONE],
  // Networking mode (PANT-2766).
  ['meetings.mode', 'confirmed', 'write', true, { slug: 'studio', id: 'meeting-1', mode: 'networking' }],
  ['meetings.intro.approve', 'plain', 'write', false, ONE],
  ['meetings.intro.decline', 'plain', 'write', true, ONE],
  // Cover for me (s19): a meeting's own cover; cover for the role is the protected setting.
  ['meetings.cover', 'plain', 'write', true, { ...ONE, mode: 'notes' }],
  ['meetings.cover.status', 'read', 'read', true, ONE],
  // Cover for me, ask first (s19-ask-first): the operator's answer, and late or wait ahead of time.
  ['meetings.cover.reply', 'plain', 'write', true, { ...ONE, answer: 'start_now' }],
  ['meetings.cover.say', 'plain', 'write', true, { ...ONE, say: 'late' }],
  // Listen only, take part or run the meeting (PANT-4301): what lets it speak more waits for a person.
  ['meetings.stance', 'conditional', 'write', true, { ...ONE, stance: 'host' }],
  ['meetings.stance.status', 'read', 'read', true, ONE],
  // The internal assistant sitting in (s18-sit-in): switching it on is confirmed, off is not.
  ['meetings.companion', 'confirmed', 'write', true, { ...ONE, companion: 'on' }],
  ['meetings.companion.status', 'read', 'read', true, ONE],
  // Where its private notes go (s18-private-notes): setting and verifying wait for a person at the terminal (D41).
  ['meetings.companion.slack.set', 'approval_required', 'admin', true, { slug: 'studio', destination: 'U0OPERATOR1' }],
  ['meetings.companion.slack.verify', 'approval_required', 'admin', true, { slug: 'studio' }],
  ['meetings.companion.slack.status', 'read', 'read', true, { slug: 'studio' }],
  ['meetings.companion.slack.clear', 'confirmed', 'write', true, { slug: 'studio' }],
  // The operator's private replies (s18-operator-replies): asking the room and saying a line are not MCP tools.
  ['meetings.companion.reply', 'plain', 'write', true, { ...ONE, reply: 'stay_quiet' }],
  ['meetings.companion.reply.ask', 'plain', 'write', false, { ...ONE, topic: 'pricing' }],
  ['meetings.companion.reply.say', 'plain', 'write', false, { ...ONE, line: 'One moment, please.' }],
  // The yes to a room line (s18-speak-up): the operator's word, never an AI client's.
  ['meetings.companion.room_line.approve', 'plain', 'write', false, { ...ONE, line_id: 'r1' }],
  ['meetings.start', 'plain', 'write', true, { slug: 'studio', title: 'Standup' }],
  // Local capture (PANT-2762): starting it is the operator's, never an AI client's (D97).
  ['meetings.capture.start', 'confirmed', 'write', false, { ...ONE, notice: 'chat' }],
  ['meetings.capture.stop', 'plain', 'write', true, ONE],
  ['meetings.capture.status', 'read', 'read', true, ONE],
  // Notetaker fallback (PANT-2763): the operator's one tap, and the answer to the offer.
  ['meetings.fallback.report', 'plain', 'write', true, ONE],
  ['meetings.fallback.dismiss', 'plain', 'write', true, ONE],
  ['meetings.fallback.status', 'read', 'read', true, ONE],
  // The meeting service's own transcript (PANT-4312).
  ['meetings.transcript.status', 'read', 'read', true, ONE],
  ['meetings.transcript.fetch', 'plain', 'write', true, ONE],
  // Having the service write one by itself changes a meeting there (PANT-4313).
  ['meetings.transcript.auto', 'approval_required', 'write', true, { ...ONE, state: 'on' }],
  // The browsers with a pass for the Google Meet side panel (PANT-4315).
  ['meetings.panel.show', 'read', 'read', true, { slug: 'studio' }],
  ['meetings.panel.withdraw', 'plain', 'write', true, { slug: 'studio', pass: 'panel_0123456789abcdef' }],
  ['meetings.contacts.extract', 'confirmed', 'write', true, { slug: 'studio', id: 'meeting-1' }],
  ['meetings.contacts.list', 'read', 'read_sensitive', true, { slug: 'studio', id: 'meeting-1' }],
  ['meetings.contacts.approve', 'confirmed', 'write', true, { slug: 'studio', id: 'meeting-1', contact: 'draft-1' }],
  ['meetings.contacts.reject', 'confirmed', 'write', true, { slug: 'studio', id: 'meeting-1', contact: 'draft-1' }],
  [
    'meetings.contacts.edit',
    'confirmed',
    'write',
    true,
    { slug: 'studio', id: 'meeting-1', contact: 'draft-1', field: 'role', value: 'Designer' },
  ],
  // Follow-up packet (PANT-2767).
  ['meetings.followup.build', 'confirmed', 'write', true, { slug: 'studio', id: 'meeting-1' }],
  ['meetings.followup.show', 'read', 'read_sensitive', true, { slug: 'studio', id: 'meeting-1' }],
  ['meetings.sync', 'plain', 'write', true, { slug: 'studio' }],
  // The operator's own calendars (PANT-3758): sending is confirmed as joining is, taking back is not an MCP tool.
  ['meetings.yours.calendars', 'read', 'read_sensitive', true, { slug: 'studio' }],
  ['meetings.yours.list', 'read', 'read_sensitive', true, { slug: 'studio' }],
  ['meetings.yours.send', 'confirmed', 'write', true, { slug: 'studio', id: 'a'.repeat(32) }],
  ['meetings.yours.unsend', 'plain', 'write', false, ONE],
  ['meetings.yours.choose', 'conditional', 'write', true, { slug: 'studio', show: [], busy: [] }],
  // "Take notes in my meetings" (PANT-4248): one more calendar, or more meetings a day, waits for a person.
  ['meetings.yours.notes', 'conditional', 'write', true, { slug: 'studio', calendars: ['work@example.com'] }],
  // The assistant a meeting names (PANT-3337).
  ['meetings.assistant', 'confirmed', 'admin', true, { slug: 'studio', id: 'meeting-1', assistant: 'bo' }],
  // One meeting's research override (PANT-3342): raising it waits for a person.
  ['meetings.research', 'conditional', 'admin', true, { slug: 'studio', id: 'meeting-1', depth: 'deep' }],
] as const;

const classOf = (name: string, input: Record<string, unknown>): string => {
  const op = operations.get(name);
  if (op === undefined) return 'missing';
  if (op.class === 'approval_required') return op.class;
  if (op.approvalRequiredWhen !== undefined) return 'conditional';
  if (op.confirm !== undefined) return isScriptable(op.confirm, input) ? 'confirmed' : 'a person only';
  return op.mutates ? 'plain' : 'read';
};

/** Where the full notes go is one choice for the install (PANT-4251): test/meetings/notes-to.test.ts has it. */
const ofOneReceptionist = (op: { name: string; installWide?: boolean }) =>
  op.name.startsWith('meetings.') && op.installWide !== true;

describe('meetings operations (J3.38)', () => {
  it('every operation on every surface it belongs to', async () => {
    const mine = operations.operations.filter(ofOneReceptionist);
    expect(mine.map((op) => op.name)).toEqual(PLAN.map(([name]) => name));
    for (const [name, kind, scope, onMcp, input] of PLAN) {
      const op = operations.get(name);
      expect(classOf(name, input), name).toBe(kind);
      expect(op, name).toMatchObject({
        surfaces: { cli: true, api: true, mcp: onMcp },
        scopes: typeof scope === 'string' ? [scope] : scope,
        slugArg: 'slug',
      });
      expect(op?.confirm?.describe(input as never) ?? '', name).not.toContain('00000000000');
    }

    const services = {} as OperationServices;
    const full = createMcpServer(operations, { home: makeHome(), services }, { scope: 'full' });
    const reading = createMcpServer(operations, { home: makeHome(), services });
    const names = (server: typeof full) => server.operations.filter(ofOneReceptionist).map((op) => op.name);
    try {
      expect(names(full)).toEqual(PLAN.filter(([, , , onMcp]) => onMcp).map(([name]) => name));
      expect(names(reading)).toEqual([
        'meetings.list',
        'meetings.show',
        'meetings.joiners.status',
        'meetings.ways',
        'meetings.test_calls',
        'meetings.chat.list',
        'meetings.cover.status',
        'meetings.stance.status',
        'meetings.companion.status',
        'meetings.companion.slack.status',
        'meetings.capture.status',
        'meetings.fallback.status',
        'meetings.transcript.status',
        'meetings.panel.show',
      ]);
    } finally {
      await full.close();
      await reading.close();
    }

    const excluded = EXCLUSIONS.filter((entry) => entry.name.startsWith('meetings'));
    expect(excluded.map(({ name, cli, api, mcp }) => ({ name, cli, api, mcp }))).toEqual(
      [
        'meetings.admit',
        'meetings.decline',
        'meetings.intro.approve',
        'meetings.companion.reply.ask',
        'meetings.companion.reply.say',
        'meetings.companion.room_line.approve',
        'meetings.capture.start',
        'meetings.leave',
        'meetings.yours.unsend',
        'meetings.open',
      ].map((name) => ({
        name,
        cli: true,
        api: true,
        mcp: false,
      })),
    );
    for (const { name, why_not_mcp } of excluded) expect(why_not_mcp, name).toContain('AI client');
    expect(COMMAND_EXCLUSIONS.filter((entry) => entry.command.startsWith('meetings'))).toEqual([]);
  });
});
