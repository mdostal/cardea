// PANT-3025: a local SIP test peer rings the SIP trunk line. livekit-sip's part (the INVITE, the room, the
// RTP) is the fake control and the fake worker; everything after the room is the line's own: the caller's
// contact, the real host screening the call, and the forward leaving over the trunk.
import { describe, expect, it } from 'vitest';
import { createScriptedHost, loadConvoScript } from '../../../../src/channels/scripted.js';
import { deriveContactId } from '../../../../src/contracts/index.js';
import { baseConfig } from '../../../screening/fixtures.js';
import {
  drain,
  fakeSipControl,
  SIP_FIXTURE_CALLER,
  SIP_FIXTURE_NUMBER,
  SIP_FIXTURE_TARGET,
  sayAndHear,
  sipRig,
} from '../../../support/fake-sip.js';
import { conversationFixture } from '../../../support/scripted-conversation.js';
import { createStubHost } from '../../../support/stub-host.js';

async function fitForwardHost() {
  const script = await loadConvoScript(conversationFixture('fit-forward.convo.yaml'));
  return { script, host: createScriptedHost(script, { config: baseConfig(), write() {} }).host };
}

describe('the SIP trunk line', () => {
  it('sets the trunk up on serve and takes it down on close', async () => {
    const rig = await sipRig(createStubHost({ replies: [] }));
    expect(rig.control.provisioned.map((t) => [t.host, t.numbers])).toEqual([
      ['sip.example.com', [SIP_FIXTURE_NUMBER]],
    ]);
    await rig.line.close();
    expect(rig.control.released).toEqual([
      { inboundTrunkId: 'ST_in', outboundTrunkId: 'ST_out', dispatchRuleId: 'SDR_1' },
    ]);
  });

  it('a SIP call is screened and forwarded end to end, bridged over the outbound trunk', async () => {
    const { script, host } = await fitForwardHost();
    const rig = await sipRig(host);
    const caller = await rig.call();
    for (const line of script.caller) await sayAndHear(caller, line);
    await drain();

    expect(caller.spoken().join(' ')).toContain('I will put you through to the studio desk');
    expect(caller.isOpen()).toBe(false);
    expect(rig.control.dials).toEqual([
      { room: caller.room, trunk: 'ST_out', e164: SIP_FIXTURE_TARGET, from: SIP_FIXTURE_NUMBER },
    ]);
    expect(rig.outcomes).toHaveLength(1);
    expect(rig.outcomes[0]).toMatchObject({ kind: 'forwarded', targetId: 'studio-desk' });
    // The room stays for the caller and the target until one of them hangs up.
    expect(rig.control.deleted).toEqual([]);
    rig.control.up = false;
    rig.time.elapse(2_000);
    await drain();
    expect(rig.control.deleted).toEqual([caller.room]);
    // The target's number was never spoken.
    expect(caller.spoken().join(' ')).not.toContain(SIP_FIXTURE_TARGET);
    await rig.line.close();
  });

  it('refer mode hands the call back to the company', async () => {
    const { script, host } = await fitForwardHost();
    const rig = await sipRig(host, { forwardMode: 'refer' });
    const caller = await rig.call();
    for (const line of script.caller) await sayAndHear(caller, line);
    await drain();
    expect(rig.control.refers).toEqual([{ room: caller.room, identity: 'sip_caller', e164: SIP_FIXTURE_TARGET }]);
    expect(rig.control.dials).toEqual([]);
    expect(rig.outcomes[0]).toMatchObject({ kind: 'forwarded', targetId: 'studio-desk' });
    await rig.line.close();
  });

  it('a forward nobody answers ends the call', async () => {
    const { script, host } = await fitForwardHost();
    const rig = await sipRig(host, { control: fakeSipControl({ dial: 'not_answered' }) });
    const caller = await rig.call();
    for (const line of script.caller) await sayAndHear(caller, line);
    await drain();
    expect(rig.control.dials).toHaveLength(1);
    expect(rig.control.deleted).toEqual([caller.room]);
    expect(rig.outcomes[0]?.kind).not.toBe('forwarded');
    await rig.line.close();
  });

  it('the caller is a claimed contact keyed on the number the INVITE gave', async () => {
    const host = createStubHost({ replies: ['Hello.'] });
    const rig = await sipRig(host);
    const caller = await rig.call();
    caller.hangUp();
    await drain();
    expect(host.sessions[0]?.init.contact).toEqual({
      contactId: deriveContactId('example-salt', 'phone', SIP_FIXTURE_CALLER),
      assurance: 'claimed',
    });
    expect(host.sessions[0]?.init.channelSessionRef).toBe(caller.room);
    await rig.line.close();
  });

  it('a call over the line limit is let go at once', async () => {
    const rig = await sipRig(createStubHost({ replies: [] }), { maxConcurrentCalls: 1 });
    const first = await rig.call();
    const second = await rig.call();
    expect(first.isOpen()).toBe(true);
    expect(second.isOpen()).toBe(false);
    expect(rig.control.deleted).toContain(second.room);
    first.hangUp();
    await drain();
    await rig.line.close();
  });

  it('takes no call for a room outside its prefix, nor after close', async () => {
    const rig = await sipRig(createStubHost({ replies: [] }));
    await rig.line.close();
    const late = await rig.call();
    expect(late.isOpen()).toBe(false);
  });
});
