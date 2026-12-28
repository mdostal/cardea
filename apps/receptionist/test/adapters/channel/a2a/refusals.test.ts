// C4.67: text and three methods, nothing else, and none of the refusals costs a model call.
import { afterEach, describe, expect, it } from 'vitest';
import { TEXT_LINES } from '../../../../src/channels/text/lines.js';
import { message, rigs, textsOf } from './rig.js';

const { make, closeAll } = rigs();
afterEach(closeAll);

const FILE = { kind: 'file', file: { name: 'note.txt', mimeType: 'text/plain', bytes: 'aGVsbG8=' } };
const DATA = { kind: 'data', data: { note: 'hello' } };

describe('C4.67 what the endpoint refuses', () => {
  it('only text, only three methods', async () => {
    const r = await make();
    const peer = await r.peer();

    for (const part of [FILE, DATA]) {
      const { body } = await r.rpc('message/send', { message: message('', { parts: [part] }) }, peer);
      expect(body.result.status.state).toBe('rejected');
      expect(textsOf(body.result)).toEqual([TEXT_LINES.files]);
    }

    // Over the cap: refused on its size, before anybody looks at whether it is JSON.
    const large = Buffer.alloc(70 * 1024, '{');
    const big = await r.post(large, { authorization: `Bearer ${peer.token}` });
    expect(big.status).toBeGreaterThanOrEqual(400);
    expect(big.raw).not.toContain('-32700');

    const codes = async (method: string, version?: string) =>
      (await r.rpc(method, { message: message('Hello.') }, peer, version)).body.error.code;
    for (const method of ['message/stream', 'tasks/resubscribe']) expect(await codes(method)).toBe(-32004);
    for (const method of ['SendStreamingMessage', 'SubscribeToTask']) expect(await codes(method, '1.0')).toBe(-32004);
    for (const verb of ['set', 'get', 'list', 'delete']) {
      expect(await codes(`tasks/pushNotificationConfig/${verb}`)).toBe(-32003);
    }
    expect(await codes('CreateTaskPushNotificationConfig', '1.0')).toBe(-32003);
    for (const method of ['tasks/list', 'agent/getAuthenticatedExtendedCard', 'SendMessage', 'constructor', '']) {
      expect(await codes(method), method).toBe(-32601);
    }
    for (const method of ['ListTasks', 'GetExtendedAgentCard', 'message/send']) {
      expect(await codes(method, '1.0'), method).toBe(-32601);
    }
    expect(await codes('message/send', '2.0')).toBe(-32009);

    const raw = async (body: string) =>
      (await r.post(body, { authorization: `Bearer ${peer.token}` })).body.error.code as number;
    expect(await raw('{')).toBe(-32700);
    expect(await raw('[]')).toBe(-32600);
    expect(await raw('{"jsonrpc":"2.0","id":1}')).toBe(-32600);

    const invalid = async (sent: object) =>
      (await r.rpc('message/send', { message: sent }, peer)).body.error.code as number;
    expect(await invalid(message('Hello.', { role: 'agent' }))).toBe(-32602);
    expect(await invalid(message('Hello.', { parts: [] }))).toBe(-32602);
    expect(await invalid(message('   '))).toBe(-32602);

    expect(r.model.requests).toEqual([]);
    expect(r.ofType('session.started')).toEqual([]);
    expect(r.errors).toEqual([]);
  });

  it('text with a file is answered, and the file is not opened', async () => {
    const r = await make();
    const peer = await r.peer();
    const mixed = message('', { parts: [{ kind: 'text', text: 'See the note.' }, FILE] });
    const { body } = await r.rpc('message/send', { message: mixed }, peer);
    expect(body.result.status.state).toBe('completed');
    expect(textsOf(body.result)).toEqual(expect.arrayContaining(['Thank you, noted.', TEXT_LINES.files]));
    expect(JSON.stringify(r.model.requests)).not.toContain('aGVsbG8');
  });

  it('operator only: every peer gets the fixed line and no model call', async () => {
    const r = await make({ audience: 'operator_only' });
    const task = await r.say(await r.peer(), 'Hello.');
    expect(task.status.state).toBe('rejected');
    expect(textsOf(task)).toEqual([TEXT_LINES.operatorOnly]);
    expect(r.model.requests).toEqual([]);
  });
});
