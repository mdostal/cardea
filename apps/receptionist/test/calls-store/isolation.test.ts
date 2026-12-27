// S1.55: each receptionist reads only its own file (D10). An id from A, asked for under B, is not
// found, and nothing of A's is in B's file.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { OperationError } from '../../src/operations/registry.js';
import { receptionistDbPath } from '../store/fixtures.js';
import { callWithMessage, context, facts, homeWith, invoke, message, seed } from './fixtures.js';

describe('call records are per receptionist (S1.55)', () => {
  it("A cannot read B's messages by id", async () => {
    const f = await homeWith(['alpha', 'bravo']);
    const marker = 'alpha-only-caller-0000';
    const call = callWithMessage(1, { message: message(1, { callerName: marker }) });
    await seed(f, 'alpha', [call]);
    const ctx = context(f);
    const id = call.message?.id as string;

    // Readable under alpha.
    const shown = (await invoke(ctx, 'messages.show', { slug: 'alpha', id })) as { message: { caller_name: string } };
    expect(shown.message.caller_name).toBe(marker);

    // Not under bravo: not found, and the error names neither A's text nor the id.
    for (const [name, input] of [
      ['messages.show', { slug: 'bravo', id }],
      ['messages.mark_read', { slug: 'bravo', id }],
      ['calls.show', { slug: 'bravo', id: call.callId }],
    ] as const) {
      const error = await invoke(ctx, name, input).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(OperationError);
      expect((error as Error).message).toMatch(/There is no such/);
      expect((error as Error).message).not.toContain(marker);
    }
    expect(await invoke(ctx, 'messages.list', { slug: 'bravo' })).toEqual({ messages: [] });
    expect(await invoke(ctx, 'calls.list', { slug: 'bravo' })).toEqual({ calls: [] });

    // mark_read under bravo did not touch alpha's message.
    const unread = (await invoke(ctx, 'messages.list', { slug: 'alpha', unread: true })) as { messages: unknown[] };
    expect(unread.messages).toHaveLength(1);

    await f.stores.closeAll();
    expect(readFileSync(receptionistDbPath(f.home, 'bravo')).includes(marker)).toBe(false);
    expect(readFileSync(receptionistDbPath(f.home, 'alpha')).includes(marker)).toBe(true);
  });
});

it('looks past the page and ignores local tests when finding the first finished phone call', async () => {
  const f = await homeWith(['alpha', 'bravo']);
  const phone = facts({ channelId: 'channel.phone-twilio' });
  await seed(f, 'alpha', [
    callWithMessage(0, { facts: facts({ ...phone, meeting: { id: 'dial-in', leaveReason: 'scheduled_end' } }) }),
    callWithMessage(1, { facts: facts({ channelId: 'channel.local' }) }),
    callWithMessage(2, { facts: phone }),
    callWithMessage(3, { facts: phone }),
  ]);
  const list = (slug: string) => invoke(context(f), 'calls.list', { slug, limit: 1, include_first_phone: true });
  expect(await list('bravo')).toMatchObject({ first_phone_id: null });
  expect(await list('alpha')).toMatchObject({ first_phone_id: 'call-0002', calls: [{ id: 'call-0003' }] });
});
