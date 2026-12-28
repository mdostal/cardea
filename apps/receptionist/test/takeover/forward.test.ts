// UI.45: the operator puts a call through now. It needs the confirmation and a configured target, by
// its id; the open questions do not hold it back, and no input anywhere takes a number.
import { describe, expect, it } from 'vitest';
import { createConsoleChannel } from '../../src/channels/console/adapter.js';
import { callsLiveForwardOperation } from '../../src/operations/ops/calls-live.js';
import { messageOutput } from '../../src/takeover/service.js';
import { FICTIONAL_E164 } from '../screening/fixtures.js';
import { OPERATOR, settled, takeoverRig } from '../support/takeover-rig.js';

describe('forward now (UI.45)', () => {
  it('put through now needs confirmation and a configured target', async () => {
    const rig = takeoverRig();
    const call = await rig.begin();
    const input = { slug: 'studio', session_id: call.sessionId };
    const confirmed = (target_id?: string) => {
      const asked = { ...input, ...(target_id === undefined ? {} : { target_id }) };
      return { ...asked, confirm: callsLiveForwardOperation.confirm?.describe(asked as never) };
    };

    const bare = await rig.api('calls.live.forward', input);
    expect(bare.status).toBe(409);
    expect(bare.body.error.code).toBe('confirm_required');

    const unknown = await rig.api('calls.live.forward', confirmed('premium-desk'));
    expect(unknown.status).toBe(400);
    expect(unknown.body.error.message).toBe('unknown_target: that is not the id of a configured forward target.');
    // A number is no target id, and there is no field for one.
    expect((await rig.api('calls.live.forward', confirmed(FICTIONAL_E164))).status).toBe(400);
    expect((await rig.api('calls.live.forward', { ...confirmed(), number: FICTIONAL_E164 })).status).toBe(400);
    expect(Object.keys(callsLiveForwardOperation.input.shape).sort()).toEqual(['session_id', 'slug', 'target_id']);
    expect(rig.forwarded).toEqual([]);
    expect(rig.audit).toEqual([]);

    // No question was answered, the model was never asked, and it goes through to the first target.
    const put = await rig.api('calls.live.forward', confirmed());
    expect(put.body.data).toEqual({ session_id: call.sessionId, target_id: 'studio-desk', simulated: false });
    expect(rig.forwarded).toEqual([
      { sessionId: call.sessionId, targetId: 'studio-desk', speak: rig.config.closingLines.forwarded },
    ]);
    expect(rig.model.requests).toHaveLength(0);
    expect(rig.audit).toEqual([{ sessionId: call.sessionId, action: 'forward_now', by: OPERATOR }]);
    // It is leaving: nothing more can be done to it, and the model does not answer it any more.
    expect(await call.say('Hello?')).toEqual([]);
    expect(rig.model.requests).toHaveLength(0);
    expect((await rig.api('calls.live.forward', confirmed())).body.error.message).toContain('not_live');
  });

  it('the live list names where it would go, by id and label', async () => {
    const rig = takeoverRig();
    const call = await rig.begin();
    const message = await rig.begin('message_only');
    const listed = async () => {
      const { sessions } = (await rig.api('calls.live.list', { slug: 'studio' })).body.data;
      return Object.fromEntries(
        sessions.map((s: { session_id: string; forward_target: unknown }) => [s.session_id, s.forward_target]),
      );
    };
    const [target] = rig.config.forwardTargets;
    const before = await listed();
    expect(before).toEqual({
      [call.sessionId]: { id: 'studio-desk', label: target?.label },
      // A forward already failed there, so it can go nowhere.
      [message.sessionId]: null,
    });
    expect(JSON.stringify(before)).not.toMatch(/\+\d|555/);
    // With no target configured there is nothing to name.
    const bare = takeoverRig({ config: { ...rig.config, forwardTargets: [] } });
    await bare.begin();
    const { sessions } = (await bare.api('calls.live.list', { slug: 'studio' })).body.data;
    expect(sessions[0].forward_target).toBeNull();
  });

  it('is simulated on the console, where nothing is dialed', async () => {
    const printed: string[] = [];
    let leave: () => void = () => {};
    const gone = new Promise<void>((resolve) => {
      leave = resolve;
    });
    const channel = createConsoleChannel({
      // The caller says one thing and then stays on the line.
      lines: (async function* () {
        yield 'Hello.';
        await gone;
      })(),
      write: (line) => void printed.push(line),
      timers: { setInterval: () => 0, clearInterval: () => {} },
      salt: 'takeover-test',
      callerLabel: 'console',
    });
    const rig = takeoverRig({ output: messageOutput(channel) });
    const running = channel.run(rig.host, new AbortController().signal);
    while (rig.model.requests.length === 0) await settled();
    await settled();

    await rig.service.say('call-1', 'One moment.', OPERATOR);
    expect(printed).toContain('[operator] One moment.');
    expect(await rig.service.forward('call-1', undefined, OPERATOR)).toEqual({
      targetId: 'studio-desk',
      simulated: true,
    });
    await running;
    leave();

    expect(rig.ofType('forward.attempted').map((e) => e.data)).toEqual([
      { targetId: 'studio-desk', mode: 'simulated', by: 'operator' },
    ]);
    expect(channel.outcome).toMatchObject({
      kind: 'forwarded',
      targetId: 'studio-desk',
      mode: 'simulated',
      by: 'operator',
    });
    expect(printed.join('\n')).not.toContain(FICTIONAL_E164);
  });

  it('a conversation that can only take a message offers no forward', async () => {
    const rig = takeoverRig();
    const call = await rig.begin('message_only');
    expect(rig.ofType('session.started')[0]?.data.controls).not.toContain('forward_now');
    await expect(rig.service.forward(call.sessionId, undefined, OPERATOR)).rejects.toMatchObject({
      code: 'message_only',
    });
  });
});
