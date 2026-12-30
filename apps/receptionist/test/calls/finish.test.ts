import type { ConversationOutcome } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { finishCall } from '../../src/calls/finish.js';
import type { CallOutcome, EndHow } from '../../src/contracts/index.js';
import { endedConversation, finishDeps } from './support.js';

const MESSAGE = { type: 'take_message', message: { callerName: 'Sam Example', reason: 'an order' } } as const;
const FORWARD_OK: EndHow = { by: 'forward_result', result: { targetId: 'desk', mode: 'cold', reached: 'yes' } };
const FORWARD_NO: EndHow = { by: 'forward_result', result: { targetId: 'desk', mode: 'warm', reached: 'no' } };

describe('finishCall', () => {
  it.each<[string, ConversationOutcome, EndHow, Partial<CallOutcome>]>([
    [
      'forward',
      { action: { type: 'forward', targetId: 'desk' }, cause: 'decision' },
      FORWARD_OK,
      { kind: 'forwarded', targetId: 'desk', mode: 'cold', reached: 'yes' },
    ],
    [
      'take_message (decision)',
      { action: MESSAGE, cause: 'decision' },
      { by: 'engine' },
      { kind: 'message_taken', why: 'no_fit' },
    ],
    [
      'take_message (limit)',
      { action: MESSAGE, cause: 'limit' },
      { by: 'engine' },
      { kind: 'message_taken', why: 'limit_reached' },
    ],
    [
      'take_message (monitor or guard hand-off)',
      {
        action: { type: 'take_message', message: {} },
        cause: 'guard',
        verdict: { verdict: 'handoff', reason: 'loop_detected' },
      },
      { by: 'engine' },
      { kind: 'message_taken', why: 'limit_reached' },
    ],
    [
      'take_message (model_failure)',
      { action: { type: 'take_message', message: {} }, cause: 'model_failure' },
      { by: 'engine' },
      { kind: 'message_taken', why: 'operator_unavailable' },
    ],
    [
      'end',
      { action: { type: 'end', reason: 'completed' }, cause: 'decision' },
      { by: 'engine' },
      { kind: 'ended', why: 'completed' },
    ],
  ])('engine outcome maps to call outcome: %s', async (_name, engine, how, expected) => {
    const deps = finishDeps();
    const outcome = await finishCall(deps, endedConversation(engine), how);
    expect(outcome).toMatchObject(expected);
    expect(deps.sink.entries).toHaveLength(1);
    expect(deps.sink.entries[0]?.outcome).toEqual(outcome);
    if (outcome.kind === 'message_taken') {
      expect(outcome.messageId).toBe('msg-1');
      expect(deps.sink.entries[0]?.message).toMatchObject({ id: 'msg-1', summaryProvenance: 'summary' });
    } else {
      expect(deps.sink.entries[0]?.message).toBeUndefined();
    }
  });

  it('a message-only receptionist takes every message, so a decision there is not no_fit (PANT-2675)', async () => {
    const decided = endedConversation({ action: MESSAGE, cause: 'decision' });
    const messageOnly = await finishCall(finishDeps({ messageOnly: true }), decided, { by: 'engine' });
    expect(messageOnly).toMatchObject({ kind: 'message_taken', why: 'operator_unavailable' });
    // A limit still says so.
    const limited = endedConversation({ action: MESSAGE, cause: 'limit' });
    expect(await finishCall(finishDeps({ messageOnly: true }), limited, { by: 'engine' })).toMatchObject({
      why: 'limit_reached',
    });
  });

  it('failed forward becomes a message or an end', async () => {
    const engine: ConversationOutcome = { action: { type: 'forward', targetId: 'desk' }, cause: 'decision' };

    const withMessage = finishDeps();
    const taken = await finishCall(
      withMessage,
      endedConversation(engine, { messageAfterForward: { callerName: 'Sam Example', reason: 'call back' } }),
      FORWARD_NO,
    );
    expect(taken).toEqual({ kind: 'message_taken', messageId: 'msg-1', why: 'forward_failed' });
    expect(withMessage.sink.entries[0]?.message).toMatchObject({ callerName: 'Sam Example', reason: 'call back' });

    const without = finishDeps();
    expect(await finishCall(without, endedConversation(engine), FORWARD_NO)).toEqual({
      kind: 'ended',
      why: 'completed',
    });
    expect(without.sink.entries[0]?.message).toBeUndefined();

    // Who it was and what about comes first in its record, within the length of a summary (PANT-4292).
    const noted = finishDeps({ notTaken: () => 'Nobody took the call. About: "slow invoices".' });
    await finishCall(noted, endedConversation(engine), FORWARD_NO);
    expect(noted.sink.entries[0]?.summary).toMatch(/^Nobody took the call\. About: "slow invoices"\. \S/);
    expect(noted.sink.entries[0]?.summary?.length).toBeLessThanOrEqual(600);

    // A forward the channel never reported on is not a forward either.
    expect(await finishCall(finishDeps(), endedConversation(engine), { by: 'caller_hung_up' })).toEqual({
      kind: 'ended',
      why: 'caller_hung_up',
    });
  });

  it('an unknown reach on a cold transfer still counts as forwarded', async () => {
    const engine: ConversationOutcome = { action: { type: 'forward', targetId: 'desk' }, cause: 'decision' };
    const how: EndHow = { by: 'forward_result', result: { targetId: 'desk', mode: 'cold', reached: 'unknown' } };
    expect(await finishCall(finishDeps(), endedConversation(engine), how)).toMatchObject({
      kind: 'forwarded',
      reached: 'unknown',
    });
  });

  it('a guard end keeps its reason, and a hang-up before any action is caller_hung_up', async () => {
    const guarded: ConversationOutcome = {
      action: { type: 'end', reason: 'no_fit' },
      cause: 'guard',
      verdict: { verdict: 'end', reason: 'override_attempt' },
    };
    expect(await finishCall(finishDeps(), endedConversation(guarded), { by: 'engine' })).toEqual({
      kind: 'ended',
      why: 'override_attempt',
    });
    expect(await finishCall(finishDeps(), endedConversation(undefined), { by: 'caller_hung_up' })).toEqual({
      kind: 'ended',
      why: 'caller_hung_up',
    });
  });
});
