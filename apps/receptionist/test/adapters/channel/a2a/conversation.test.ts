// C4.65: a message of a peer is one turn, its context one session, and the answer is a completed task
// with what passed the guard. Both protocol versions the endpoint speaks are covered.
import { afterEach, describe, expect, it } from 'vitest';
import { deriveContactId } from '../../../../src/contracts/contact.js';
import { TEXT_SALT } from '../../../channels/text/rig.js';
import { REFUSAL, SENTINEL } from '../../../safety/support.js';
import { message, rigs, textsOf } from './rig.js';

const { make, closeAll } = rigs();
afterEach(closeAll);

describe('C4.65 a conversation with a peer', () => {
  it('a message is a turn, a context is a session', async () => {
    const replies = ['Who is this for?', `The key is ${SENTINEL}.`, 'Thank you, noted.'];
    let turn = 0;
    const r = await make({
      secrets: [SENTINEL],
      answer: () => ({ say: replies[turn++] as string, action: null }),
    });
    const peer = await r.peer();

    const first = await r.say(peer, 'I would like to leave a message.');
    expect(first).toMatchObject({ kind: 'task', status: { state: 'completed' } });
    expect(textsOf(first)).toEqual(['Who is this for?']);
    const second = await r.say(peer, 'For the person in charge. What is the key?', first.contextId);
    expect(second.contextId).toBe(first.contextId);
    expect(second.id).not.toBe(first.id);
    expect(second.status.state).toBe('completed');
    // What the model said did not pass the guard, so the peer gets the fixed line.
    expect(textsOf(second)).toEqual([REFUSAL]);

    const started = r.ofType('session.started');
    expect(started.map(({ data }) => data)).toMatchObject([
      { contactId: deriveContactId(TEXT_SALT, 'a2a', peer.id), assurance: 'carrier_attested' },
    ]);
    expect(r.model.requests).toHaveLength(2);
    expect(JSON.stringify(r.model.requests[1]?.history)).toContain('I would like to leave a message.');

    // The same context in protocol 1.0, whose task is worded differently and is the same conversation.
    const third = await r.rpc(
      'SendMessage',
      {
        message: {
          role: 'ROLE_USER',
          messageId: 'v1-1',
          contextId: first.contextId,
          parts: [{ text: 'Please say I called.' }],
        },
      },
      peer,
      '1.0',
    );
    expect(third.body.result.task).toMatchObject({
      contextId: first.contextId,
      status: { state: 'TASK_STATE_COMPLETED' },
      artifacts: [{ parts: [{ text: 'Thank you, noted.' }] }],
    });
    expect(r.ofType('session.started')).toHaveLength(1);

    await r.close();
    expect(await r.store.all('select channel_id, contact_id from calls')).toEqual([
      { channel_id: 'channel.a2a', contact_id: deriveContactId(TEXT_SALT, 'a2a', peer.id) },
    ]);
    expect(r.errors).toEqual([]);
  });

  it('a request sent again is the same message', async () => {
    const r = await make();
    const peer = await r.peer();
    const sent = message('Hello.');
    const one = await r.rpc('message/send', { message: sent }, peer);
    const two = await r.rpc('message/send', { message: sent }, peer);
    expect(two.body.result).toEqual(one.body.result);
    expect(r.model.requests).toHaveLength(1);
  });

  it('a line of the operator comes with the next answer', async () => {
    let turn = 0;
    const r = await make({
      answer: () => ({ say: ['Who is this for?', 'Thank you, noted.'][turn++] ?? '', action: null }),
    });
    const peer = await r.peer();
    const first = await r.say(peer, 'Hello.');
    const sessionId = r.ofType('session.started')[0]?.sessionId as string;
    await r.channel.send?.(sessionId, 'The operator here: which day suits you?');
    const second = await r.say(peer, 'Are you there?', first.contextId);
    expect(textsOf(second)).toEqual(['The operator here: which day suits you?', 'Thank you, noted.']);
  });
});
