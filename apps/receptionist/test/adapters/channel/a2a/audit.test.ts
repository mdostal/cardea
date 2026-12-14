// C4.70, second half: one audit row per request, with ids and closed words and never a word of text.
import { afterEach, describe, expect, it } from 'vitest';
import { message, rigs } from './rig.js';

const { make, closeAll } = rigs();
afterEach(closeAll);

const MARK = 'quince marmalade';

describe('C4.70 audit of requests', () => {
  it('audit without text', async () => {
    const r = await make({ answer: () => ({ say: `You said ${MARK}.`, action: null }) });
    const peer = await r.peer(`Agent of ${MARK}`);
    const task = await r.say(peer, `About the ${MARK}.`);
    const ask = (method: string, params: unknown) => r.rpc(method, params, peer, undefined, MARK);
    await ask('message/send', { message: message(MARK, { contextId: task.contextId }) });
    await ask('message/send', { message: message('', { parts: [{ kind: 'data', data: { MARK } }] }) });
    await ask('message/send', { message: message('') });
    await ask('tasks/get', { id: task.id });
    await ask('tasks/get', { id: MARK });
    await ask('tasks/cancel', { id: task.id });
    await ask('message/stream', { message: message(MARK) });
    await ask('tasks/pushNotificationConfig/get', { id: MARK });
    await ask(MARK, { text: MARK });

    const rows = await r.requests();
    expect(rows.map((row) => [row.subject_id, row.method, row.reason])).toEqual(
      [
        ['send', 'completed'],
        ['send', 'completed'],
        ['send', 'rejected'],
        ['send', 'invalid'],
        ['get', 'completed'],
        ['get', 'task_not_found'],
        ['cancel', 'not_cancelable'],
        ['stream', 'unsupported'],
        ['push', 'unsupported'],
        ['other', 'method_not_found'],
      ].map((row) => [peer.id, ...row]),
    );
    // Nor is the label or the token in any row of the log.
    const all = JSON.stringify(await r.store.all('select * from audit_log'));
    expect(all).not.toContain(MARK);
    expect(all).not.toContain(peer.token);
  });
});
