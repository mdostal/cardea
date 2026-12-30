// PANT-4295: what a caller was saying when the line went reaches the record, whoever ended the call.
import { describe, expect, it } from 'vitest';
import { LIVE_SESSION, liveRig } from '../../support/gemini-live-rig.js';

const partyLines = (rig: Awaited<ReturnType<typeof liveRig>>): string[] =>
  rig.governor
    .state()
    .history.filter((line) => line.role === 'party')
    .map((line) => line.text);

describe('words Live had transcribed and nothing had answered yet', () => {
  it('are kept when the caller hangs up over them', async () => {
    const rig = await liveRig();
    rig.fake.latest().hear('Tell Robin the wrong person signed the contract.');
    await rig.advance(40);
    rig.phone.socket.close(1000);
    await rig.advance(100);
    expect(partyLines(rig)).toEqual(['Tell Robin the wrong person signed the contract.']);
  });

  it('are kept when the call is ended for them', async () => {
    const rig = await liveRig();
    rig.fake.latest().hear('Dinner at six.');
    await rig.advance(40);
    const done = rig.runtime.terminate(LIVE_SESSION, 'shutdown');
    await rig.advance(1000);
    await done;
    expect(partyLines(rig)).toEqual(['Dinner at six.']);
  });

  it('are handed on as last words when the conversation is over already', async () => {
    const rig = await liveRig();
    const last: string[] = [];
    (rig.conversation as { lastWords?: (text: string) => void }).lastWords = (text) => void last.push(text);
    rig.fake.latest().hear('And the gate is open.');
    await rig.advance(40);
    rig.governor.end('caller_ended');
    rig.phone.socket.close(1000);
    await rig.advance(100);
    expect(last).toEqual(['And the gate is open.']);
  });
});
