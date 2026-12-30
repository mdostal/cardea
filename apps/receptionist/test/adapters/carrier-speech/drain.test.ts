// S1.68: dispose drains: no new session is accepted, the open one keeps
// working, and dispose resolves only after it ends.
import { describe, expect, it } from 'vitest';
import { FakeRelayClient, settle } from '../../support/fake-relay.js';
import { createScriptedConversation, type FakeModel, scriptedModel } from '../../support/scripted-conversation.js';
import { CONTACT, rig } from './helpers.js';

describe('carrier speech drain', () => {
  it('dispose drains live sessions', async () => {
    const { call, runtime } = rig();
    const { relay } = await call(scriptedModel(['Hello.', 'Still here.']));
    // A socket bound but not yet attached is closed with "try again later".
    const waiting = new FakeRelayClient();
    runtime.bindSocket('call-waiting', waiting.socket);

    let disposed = false;
    const disposing = runtime.dispose().then(() => {
      disposed = true;
    });
    await settle();
    expect(waiting.closeCode).toBe(1013);

    // No new session.
    const late = new FakeRelayClient();
    expect(() => runtime.bindSocket('call-late', late.socket)).toThrow(/shutting down/);
    expect(late.closeCode).toBe(1013);
    await expect(
      runtime.attach({
        sessionId: 'call-late',
        contact: CONTACT,
        conversation: createScriptedConversation(scriptedModel(['x']), 'call-late'),
        onEvent: () => {},
      }),
    ).rejects.toThrow(/shutting down/);

    // The open session keeps working.
    relay.say('Are you still there?');
    await settle();
    expect(relay.spoken()).toEqual(['Hello.']);
    expect(disposed).toBe(false);

    relay.hangUp();
    await disposing;
    expect(disposed).toBe(true);
  });
});

describe('what they said when the line closed (PANT-4295)', () => {
  it('a turn that waited for the one before, and words still being said, are handed on once', async () => {
    // A model that never answers: the second turn waits, and the third is not finished.
    const stuck: FakeModel = () => new Promise(() => {});
    const { call } = rig();
    const { relay, conversation } = await call(stuck);
    const last: string[] = [];
    (conversation as { lastWords?: (text: string) => void }).lastWords = (text) => void last.push(text);
    relay.say('Hello, I call about the van.');
    await settle();
    relay.say('It is ready.');
    relay.say('Tell Robin the gate', { last: false });
    await settle();
    relay.hangUp();
    await settle();
    expect(conversation.turns).toHaveLength(1);
    expect(last).toEqual(['It is ready.', 'Tell Robin the gate']);
  });
});
