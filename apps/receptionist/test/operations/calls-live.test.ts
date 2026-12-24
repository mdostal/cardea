// UI.49: where the five controls are, what they need, and what is kept of each call to one.
import { afterEach, describe, expect, it } from 'vitest';
import { EXCLUSIONS } from '../../src/control/exclusions.js';
import { operations } from '../../src/operations/index.js';
import { approvalRequiredList } from '../../src/operations/registry.js';
import { ReceptionistStores } from '../../src/store/receptionist-store.js';
import type { Slug } from '../../src/store/slug.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { SLUG } from '../support/fake-providers.js';
import { type LivePhone, livePhone, until } from '../support/live-phone.js';

const NAMES = ['say', 'take', 'release', 'forward', 'end'].map((name) => `calls.live.${name}`);

let phone: LivePhone | undefined;
afterEach(async () => {
  await phone?.close();
  phone = undefined;
});

describe('calls.live.* (UI.49)', () => {
  it('surfaces, scopes and exclusions', () => {
    const ops = NAMES.map((name) => operations.get(name));
    expect(ops.map((op) => op?.scopes)).toEqual(NAMES.map(() => ['write']));
    expect(ops.map((op) => [op?.surfaces.cli, op?.surfaces.api])).toEqual(NAMES.map(() => [true, true]));
    expect(ops.filter((op) => op?.surfaces.mcp).map((op) => op?.name)).toEqual([
      'calls.live.release',
      'calls.live.end',
    ]);
    expect(ops.filter((op) => op?.confirm).map((op) => op?.name)).toEqual([
      'calls.live.take',
      'calls.live.forward',
      'calls.live.end',
    ]);
    // The camera and room pictures and the voice (S20) are no operations at all; their exclusions are checked in
    // control/parity.test.ts.
    const media = ['calls.live.camera', 'calls.live.voice', 'calls.live.room'];
    const steering = EXCLUSIONS.filter((e) => e.name.startsWith('calls.live.') && !media.includes(e.name));
    expect(steering).toEqual(
      ['say', 'take', 'forward'].map((name) => ({
        name: `calls.live.${name}`,
        cli: true,
        api: true,
        mcp: false,
        why_not_cli_or_api: expect.any(String),
        why_not_mcp: expect.stringContaining('a live call is steered by a person'),
      })),
    );
    const protectedOps = approvalRequiredList(operations).map((entry) => entry.operation);
    expect(protectedOps.filter((name) => name.startsWith('calls.live.'))).toEqual([]);
    // The line goes in and never comes back out.
    for (const op of ops) expect(Object.keys(op?.output.shape ?? {}), op?.name).not.toContain('line');
  });

  it('audited without content', async () => {
    const LINE = 'Robin will be with you in a minute.';
    phone = await livePhone();
    const p = phone;
    const call = await p.carrier.call();
    const relay = await call.connect();
    await until(async () => (await p.live()).length === 1);
    const input = { slug: SLUG, session_id: (await p.live())[0]?.session_id };
    await p.confirmed('calls.live.take', input);
    await p.api('calls.live.say', { ...input, line: LINE });
    // Refused: nothing happened, so there is no row for it.
    await p.api('calls.live.say', { ...input, line: LINE });
    await p.api('calls.live.release', input);
    await p.confirmed('calls.live.forward', input);
    await until(async () => !relay.isOpen());
    await call.sessionEnded();
    await call.operator({ kind: 'unreached', status: 'busy' });
    await call.connect();
    await until(async () => (await p.live()).length === 2);
    const fallback = (await p.live()).find((row) => row.session_id !== input.session_id)?.session_id;
    await p.confirmed('calls.live.end', { slug: SLUG, session_id: fallback });

    const registry = await openSystemStore(p.h.home);
    const stores = new ReceptionistStores(p.h.home, registry);
    const rows = await (await stores.get(SLUG as Slug)).all<Record<string, unknown>>(
      "select * from audit_log where kind = 'takeover_action' order by rowid",
    );
    await stores.closeAll();
    await registry.close();
    const row = {
      actor: 'operator',
      surface: 'api',
      via: 'api',
      token_id: expect.stringMatching(/^sha256:[0-9a-f]+$/),
      session_id: input.session_id,
    };
    expect(
      rows.map(({ reason, actor, surface, via, token_id, session_id }) => ({
        reason,
        actor,
        surface,
        via,
        token_id,
        session_id,
      })),
    ).toEqual([
      { ...row, reason: 'take' },
      { ...row, reason: 'say' },
      { ...row, reason: 'release' },
      { ...row, reason: 'forward_now' },
      { ...row, reason: 'end', session_id: fallback },
    ]);
    expect(JSON.stringify(rows)).not.toContain('Robin');
    // Nor is it in anything the service logged.
    expect(p.h.printed()).not.toContain('Robin');
  });
});
