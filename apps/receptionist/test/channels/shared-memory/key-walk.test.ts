import { describe, expect, it } from 'vitest';
import { CHAT } from '../harness.js';
import { PHONE_CHANNEL, sharedMemoryRig } from './rig.js';

describe('key walk across a mixed run (C4.74)', () => {
  it('memory is never keyed on a session', async () => {
    const r = await sharedMemoryRig();
    await r.link(r.chatId(), r.phoneId());
    const chat = await r.chat();

    const forbidden: string[] = [CHAT, PHONE_CHANNEL, 'channel.text-scripted', 'channel.phone-twilio'];

    // Three calls and three text sessions with distinct channel session refs, thread ids, and message refs.
    for (let i = 1; i <= 3; i++) {
      const callRef = `CA-unique-call-ref-${i}`;
      forbidden.push(callRef);
      const call = await r.call({ channelSessionRef: callRef });
      await call.say(`Call number ${i} about project milestone.`);
      await call.hangUp();

      const threadId = `D0THREAD-UNIQUE-${i}`;
      forbidden.push(threadId);
      const msgRef = await chat.platform.post({
        thread: threadId,
        from: 'T0EXAMPLE:U0RILEY',
        text: `Text session number ${i} about delivery.`,
      });
      forbidden.push(msgRef);
      await chat.channel.settled();
      await chat.idle();
    }

    const kvKeys = await r.read((db) => db.all<{ key: string }>('select key from adapter_kv'));
    const nodeIds = await r.read((db) => db.all<{ id: string }>('select id from kg_nodes'));

    const allKeys = [...kvKeys.map((row) => row.key), ...nodeIds.map((row) => row.id)];
    expect(allKeys.length).toBeGreaterThan(0);

    for (const key of allKeys) {
      for (const token of forbidden) {
        expect(key, `memory key "${key}" must not contain "${token}"`).not.toContain(token);
      }
    }
    expect(r.errors).toEqual([]);
  });
});
