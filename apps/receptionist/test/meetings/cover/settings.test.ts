// s19 (cover for me): the setting, with fakes only.
// - S19.01: on a new install, meetings.cover.status gives notes and N 5.
// - S19.02: meetings.cover.mode cover over MCP only creates a pending approval; the role stays notes
//   until a person approves it in the terminal.
// - S19.03: a meeting set to cover on a notes-only role is refused with the reason; a meeting set to
//   notes on a cover role is accepted.
// - S19.04: after_minutes 0, 31 and 2.5 are refused; 1, 3 and 30 are accepted.
import { describe, expect, it } from 'vitest';
import { createTerminalApprovals } from '../../../src/control/approvals/terminal.js';
import { createMcpServer } from '../../../src/control/mcp/server.js';
import { MCP_UNTRUSTED_PREFACE } from '../../../src/control/untrusted.js';
import { createMeetingsServices } from '../../../src/core/meetings.js';
import { effectiveCover } from '../../../src/meetings/cover/settings.js';
import { buildJoinerKinds } from '../../../src/meetings/joiners.js';
import { createMeetingStore } from '../../../src/meetings/store.js';
import { operations } from '../../../src/operations/index.js';
import type { OperationServices } from '../../../src/operations/types.js';
import { meetingsOf } from '../../../src/settings/schema.js';
import { openReceptionistFile } from '../../../src/store/receptionist-store.js';
import type { Slug } from '../../../src/store/slug.js';
import { onCleanup, settingsHome } from '../../settings/helpers.js';
import { hold, occurrence } from '../store-rig.js';

const STUDIO = 'studio' as Slug;

type Payload = { data?: Record<string, unknown>; error?: { message?: string } };

async function rig() {
  const h = await settingsHome();
  const services = {
    ...h.service,
    meetings: createMeetingsServices({
      registry: h.mechanism.registry,
      settings: h.service,
      kinds: buildJoinerKinds,
      open: (home) => h.mechanism.open(home),
    }),
  } as unknown as OperationServices;
  const approvals = createTerminalApprovals({ home: h.home, ops: operations, services: services as never });
  const mcp = createMcpServer(operations, { home: h.home, services, approvals }, { scope: 'full' });
  onCleanup(() => mcp.close());
  const call = async (name: string, input: Record<string, unknown>) => {
    const result = await mcp.callTool(name, input);
    const raw = result.content[0]?.text ?? '{}';
    const text = raw.startsWith(MCP_UNTRUSTED_PREFACE) ? raw.slice(MCP_UNTRUSTED_PREFACE.length + 1) : raw;
    if (result.isError === true) return { isError: true, text } as Payload & { isError: boolean; text?: string };
    return { isError: false, ...(JSON.parse(text) as Payload) } as Payload & { isError: boolean; text?: string };
  };
  const meeting = async (uid = 'event-0001@example.com') => {
    const file = await openReceptionistFile(h.home, STUDIO);
    try {
      return (await createMeetingStore(file.store).put(occurrence({ eventUid: uid }), hold)).id;
    } finally {
      await file.close();
    }
  };
  const roleCover = async () => meetingsOf((await h.stored('studio')).document as never).cover;
  /** Turns cover on for the role the only way it can be: requested, then approved by a person. */
  const approveCover = async () => {
    const asked = await call('settings.set', { slug: 'studio', key: 'meetings.cover.mode', value: 'cover' });
    const pending = (asked.data?.pending_approval as { id: string } | undefined)?.id;
    if (pending === undefined) throw new Error('turning cover on did not create a pending approval');
    const done = await approvals.approve(pending, 'operator-example');
    expect(done.ok).toBe(true);
  };
  return { h, call, meeting, roleCover, approveCover };
}

describe('cover for me: the setting (s19)', () => {
  it('S19.01: a new install takes notes and waits 5 minutes, for the role and for a meeting', async () => {
    const { call, meeting } = await rig();
    const role = await call('meetings.cover.status', { slug: 'studio' });
    expect(role.isError).toBe(false);
    expect(role.data?.cover).toEqual({
      mode: 'notes',
      mode_from: 'role',
      after_minutes: 5,
      after_minutes_from: 'role',
    });

    const id = await meeting();
    const one = await call('meetings.cover.status', { slug: 'studio', id });
    expect(one.data?.cover).toEqual({
      id,
      mode: 'notes',
      mode_from: 'role',
      after_minutes: 5,
      after_minutes_from: 'role',
    });
  });

  it('S19.02: cover over MCP is only a pending approval; the role stays notes until approved', async () => {
    const { call, roleCover, approveCover, h } = await rig();
    const asked = await call('settings.set', { slug: 'studio', key: 'meetings.cover.mode', value: 'cover' });
    expect(asked.isError).toBe(false);
    expect((asked.data?.pending_approval as { id: string } | undefined)?.id).toBeTruthy();
    expect((await roleCover()).mode).toBe('notes');
    expect((await call('meetings.cover.status', { slug: 'studio' })).data?.cover).toMatchObject({ mode: 'notes' });

    await approveCover();
    expect((await roleCover()).mode).toBe('cover');
    expect((await call('meetings.cover.status', { slug: 'studio' })).data?.cover).toMatchObject({ mode: 'cover' });
    // The audit row names the mode, never anything else.
    expect(await h.audit('studio')).toContainEqual(
      expect.objectContaining({ setting_key: 'meetings.cover.mode', from_value: 'notes', to_value: 'cover' }),
    );

    // Going back to notes needs nobody.
    const back = await call('settings.set', { slug: 'studio', key: 'meetings.cover.mode', value: 'notes' });
    expect(back.isError).toBe(false);
    expect(back.data?.pending_approval).toBeUndefined();
    expect((await roleCover()).mode).toBe('notes');
  });

  it('S19.03: cover is refused for a meeting of a notes-only role; notes is accepted on a cover role', async () => {
    const { call, meeting, approveCover } = await rig();
    const id = await meeting();
    const refused = await call('meetings.cover', { slug: 'studio', id, mode: 'cover' });
    expect(refused.isError).toBe(true);
    expect(JSON.stringify(refused)).toContain('only takes notes');
    expect((await call('meetings.cover.status', { slug: 'studio', id })).data?.cover).toMatchObject({
      mode: 'notes',
      mode_from: 'role',
    });

    await approveCover();
    const notes = await call('meetings.cover', { slug: 'studio', id, mode: 'notes' });
    expect(notes.isError).toBe(false);
    expect(notes.data).toEqual({
      cover: { id, mode: 'notes', mode_from: 'meeting', after_minutes: 5, after_minutes_from: 'role' },
      changed: true,
    });
    const other = await meeting('event-0002@example.com');
    const covered = await call('meetings.cover', { slug: 'studio', id: other, mode: 'cover' });
    expect(covered.data?.cover).toMatchObject({ mode: 'cover', mode_from: 'meeting' });
    // Unset puts the meeting back on the role's.
    const unset = await call('meetings.cover', { slug: 'studio', id, mode: 'unset' });
    expect(unset.data?.cover).toMatchObject({ mode: 'cover', mode_from: 'role' });
  });

  it('S19.04: after_minutes 0, 31 and 2.5 are refused; 1, 3 and 30 are accepted', async () => {
    const { call, meeting, h } = await rig();
    const id = await meeting();
    for (const value of [0, 31, 2.5]) {
      expect((await call('meetings.cover', { slug: 'studio', id, after_minutes: value })).isError, `${value}`).toBe(
        true,
      );
      const set = await h.service.setSetting(
        h.home,
        { slug: STUDIO, key: 'meetings.cover.after_minutes', value: String(value) },
        { actor: 'operator', via: 'cli' },
      );
      expect(set.ok, `${value}`).toBe(false);
    }
    expect((await call('meetings.cover.status', { slug: 'studio', id })).data?.cover).toMatchObject({
      after_minutes: 5,
    });
    for (const value of [1, 3, 30]) {
      const one = await call('meetings.cover', { slug: 'studio', id, after_minutes: value });
      expect(one.data?.cover, `${value}`).toMatchObject({ after_minutes: value, after_minutes_from: 'meeting' });
      const set = await call('settings.set', {
        slug: 'studio',
        key: 'meetings.cover.after_minutes',
        value: String(value),
      });
      expect(set.isError, `${value}`).toBe(false);
      expect((await call('meetings.cover.status', { slug: 'studio' })).data?.cover).toMatchObject({
        after_minutes: value,
      });
    }
  });
});

describe('the effective cover, as a pure function (s19)', () => {
  const role = (mode: 'notes' | 'cover') => ({ mode, after_minutes: 5, operator_names: [] });
  it('a notes-only role is notes whatever a meeting holds', () => {
    expect(effectiveCover(role('notes'), { mode: 'cover', after_minutes: 2 })).toEqual({
      mode: 'notes',
      mode_from: 'role',
      after_minutes: 2,
      after_minutes_from: 'meeting',
    });
  });
});

describe('cover for me: ask first over MCP (s19-ask-first)', () => {
  async function audits(h: Awaited<ReturnType<typeof rig>>['h'], id: string) {
    const file = await openReceptionistFile(h.home, STUDIO);
    try {
      return await file.store.all<{ reason: string; surface: string }>(
        "select reason, surface from audit_log where kind = 'meeting_action' and subject_id = ? order by rowid",
        [id],
      );
    } finally {
      await file.close();
    }
  }

  it('meetings.cover.say keeps the word ahead of the meeting, a later word replaces it, each audited', async () => {
    const { h, call, meeting } = await rig();
    const id = await meeting();
    const wait = await call('meetings.cover.say', { slug: 'studio', id, say: 'wait' });
    expect(wait.isError).toBe(false);
    expect(wait.data).toEqual({ id, say: 'wait', running: false });
    const late = await call('meetings.cover.say', { slug: 'studio', id, say: 'late' });
    expect(late.data).toEqual({ id, say: 'late', running: false });
    expect(await audits(h, id)).toEqual([
      { reason: 'cover_say_wait', surface: 'mcp' },
      { reason: 'cover_say_late', surface: 'mcp' },
    ]);
  });

  it('meetings.cover.reply with no running service is refused, and nothing is answered', async () => {
    const { call, meeting } = await rig();
    const id = await meeting();
    const refused = await call('meetings.cover.reply', { slug: 'studio', id, answer: 'start_now' });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain('Cardea is not running');
  });
});
