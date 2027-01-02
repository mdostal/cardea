// PANT-3653: on Plivo a put-through counts as taken only when the dial ended `completed` and the carrier's
// events prove the key: `connected` after `answer`. Everything else goes back to the caller for a message.
// The events come to a signed address of their own. Fictional numbers only.
import { createHmac, randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { plivoChannel, settingsSchema } from '../../../src/adapters/channel/phone-plivo/adapter.js';
import { plivoDescriptor } from '../../../src/adapters/channel/phone-plivo/descriptor.js';
import { provesTaken, statusWord } from '../../../src/adapters/channel/phone-plivo/dial-events.js';
import type { EndHow, PublicSocket } from '../../../src/contracts/index.js';
import { TEST_PUBLIC_URL } from '../../support/fake-carrier.js';
import { wsHeaders } from '../../support/fake-plivo.js';
import { CARRIER_TOKEN } from '../../support/fake-providers.js';
import { fakeClock } from '../../support/scripted-conversation.js';

const OWN = '+13035550103';
const CALLER = '+13035550123';
const OPERATOR = '+13035550142';
const MESSAGE_LINE = 'They could not take your call just now. I can take a message instead.';

/** One call, screened and decided for the operator, up to the `<Dial>` Cardea answers with. */
async function dialling(more: Record<string, unknown> = {}) {
  const { clock, timers, elapse, activeTimers } = fakeClock();
  const logged: string[] = [];
  const reached: string[] = [];
  const finished: EndHow[] = [];
  const outcome = { cause: 'decision', action: { type: 'forward', targetId: 'desk' } };
  const live = {
    sessionId: 's-1',
    outcome: () => outcome,
    finish: async (how: EndHow) => void finished.push(how),
  };
  const session = {
    done: Promise.resolve({ by: 'engine', reasonCode: 'x', handoff: { v: 1, kind: 'forward', targetId: 'desk' } }),
    speak() {},
  };
  const log = (fields: Record<string, unknown>, message: string) =>
    void logged.push(`${message} ${JSON.stringify(fields)}`);
  const channel = plivoChannel(
    'studio',
    settingsSchema.parse({ numberE164: OWN }),
    {
      clock,
      timers,
      runtime: { hold: () => () => {}, bindSocket() {}, attach: async () => {}, session: () => session },
      publicBaseUrl: async () => TEST_PUBLIC_URL,
      contactSalt: async () => 'studio',
      forwardTargets: { resolve: async () => ({ id: 'desk', label: 'Desk', e164: OPERATOR }) },
      openingLine: async (mode: string) => (mode === 'screen' ? 'Hello.' : MESSAGE_LINE),
      resolveLine: async () => undefined,
      log: { warn: log, info: log },
      reports: {
        forwardAttempted() {},
        forwardResult: (_session: string, _target: string, how: string) => void reached.push(how),
        runtime() {},
      },
      host: { begin: async () => live },
      ...more,
    } as unknown as Parameters<typeof plivoChannel>[2],
    { listen: vi.fn(), speak: vi.fn() },
    async () => CARRIER_TOKEN,
  );
  const id = randomUUID();
  const post = async (suffix: string, more: Record<string, string> = {}, token = CARRIER_TOKEN) => {
    const path = `/hooks/abc/${suffix}`;
    const params = new URLSearchParams({ CallUUID: id, From: CALLER.slice(1), To: OWN.slice(1), ...more });
    params.sort();
    const signature = createHmac('sha256', token)
      .update(`${TEST_PUBLIC_URL + path}?${[...params].flat().join('')}.nonce`)
      .digest('base64');
    return channel.routeHandlers.http?.[suffix]?.({
      routeId: 'abc',
      method: 'POST',
      path,
      pathSuffix: suffix,
      query: '',
      headers: { 'x-plivo-signature-v3': signature, 'x-plivo-signature-v3-nonce': 'nonce' },
      rawBody: Buffer.from(params.toString()),
    });
  };
  const answer = String((await post('voice'))?.body);
  const path = new URL(answer.match(/>(wss:[^<]+)/)?.[1] ?? '').pathname;
  let receive: ((text: string) => void) | undefined;
  const socket: PublicSocket = {
    onMessage: (cb) => {
      receive = cb;
    },
    onClose() {},
    send() {},
    close() {},
    isOpen: () => true,
  };
  channel.routeHandlers.ws?.media?.(socket, {
    method: 'GET',
    routeId: 'abc',
    pathSuffix: 'media',
    path,
    query: '',
    headers: wsHeaders(path),
  });
  await vi.waitFor(() => expect(receive).toBeDefined());
  receive?.(
    JSON.stringify({
      event: 'start',
      start: { callId: id, streamId: randomUUID() },
      extra_headers: answer.match(/extraHeaders="([^"]+)"/)?.[1],
    }),
  );
  let dial = '';
  await vi.waitFor(async () => {
    dial = String((await post('action'))?.body);
    expect(dial).toContain('<Dial');
  });
  const event = (action: string, more: Record<string, string> = {}) =>
    post('dial', { DialAction: action, DialALegUUID: id, DialBLegUUID: randomUUID(), ...more });
  /** Posts the result; when it waits for an event, lets the wait run out. */
  const result = async (more: Record<string, string>) => {
    const answered = post('result', { DialALegUUID: id, CallStatus: 'in-progress', ...more });
    for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
    elapse(1500);
    return String((await answered)?.body);
  };
  return { id, dial, post, event, result, logged, reached, finished, elapse, activeTimers, channel };
}

describe('the events of a dial on Plivo', () => {
  it('asks for them at a signed address, and refuses a forged post and an unknown call', async () => {
    const { dial, post, event, reached } = await dialling();
    expect(dial).toContain(`callbackUrl="${TEST_PUBLIC_URL}/hooks/abc/dial" callbackMethod="POST"`);
    expect(dial).toContain('confirmKey="1"');
    expect(dial).toMatch(/confirmTimeout="\d+"/);
    expect(plivoDescriptor().routes?.map((route) => route.pathSuffix)).toContain('dial');
    expect(await event('answer')).toMatchObject({ status: 200, body: '<Response></Response>' });
    const unknown = { DialAction: 'answer', DialALegUUID: randomUUID(), CallUUID: randomUUID() };
    expect((await post('dial', unknown))?.status).toBe(403);
    expect((await post('dial', { DialAction: 'connected' }, 'wrong'))?.status).toBe(403);
    expect(reached).toEqual([]);
  });

  it('the operator pressed 1: joined, and recorded as put through', async () => {
    const { event, result, reached, finished } = await dialling();
    for (const action of ['answer', 'connected', 'hangup']) await event(action);
    expect(await result({ DialStatus: 'completed' })).toBe('<Response><Hangup/></Response>');
    expect(reached).toEqual(['yes']);
    expect(finished).toEqual([{ by: 'forward_result', result: expect.objectContaining({ reached: 'yes' }) }]);
  });

  it.each([
    ['voicemail answered and pressed nothing', ['answer', 'hangup'], 'completed'],
    ['no event arrived at all', [], 'completed'],
    ['connected came without answer', ['connected', 'hangup'], 'completed'],
    ['connected came before answer', ['connected', 'answer'], 'completed'],
    ['connected came after the end', ['answer', 'hangup', 'connected'], 'completed'],
    ['an event nobody knows came in between', ['answer', 'bridged', 'connected'], 'completed'],
    ['the dial did not complete', ['answer', 'connected'], 'no-answer'],
    ['nobody answered', [], 'no-answer'],
  ])('%s: not taken, and the caller is asked for a message', async (_case, events, DialStatus) => {
    const { event, result, reached, finished } = await dialling();
    for (const action of events) await event(action);
    const answer = await result({ DialStatus });
    expect(answer).toContain(MESSAGE_LINE);
    expect(answer).toContain('<Stream');
    expect(reached).toEqual(['no']);
    expect(finished).toEqual([]);
  });

  it('rings as long as the operator chose', async () => {
    const { dial } = await dialling({ putThrough: async () => ({ ringSeconds: 45, next: false }) });
    expect(dial).toContain('<Dial timeout="45"');
    expect((await dialling()).dial).toContain('<Dial timeout="25"');
  });

  it('tries the next phone when that was chosen, each once, and then takes a message', async () => {
    const phones = [
      { id: 'desk', label: 'Desk', e164: OPERATOR },
      { id: 'studio', label: 'Studio', e164: '+13035550143' },
    ];
    const { dial, event, result, reached, finished } = await dialling({
      putThrough: async () => ({ ringSeconds: 20, next: true }),
      forwardTargets: {
        resolve: async () => phones[0],
        after: async (tried: string[]) => phones.find(({ id }) => !tried.includes(id)),
      },
    });
    expect(dial).toContain(`<Number>${OPERATOR}</Number>`);
    // Voicemail took the first one: what was heard of it does not count for the second.
    for (const action of ['answer', 'hangup']) await event(action);
    const second = await result({ DialStatus: 'completed' });
    expect(second).toContain('<Dial timeout="20"');
    expect(second).toContain('<Number>+13035550143</Number>');
    expect(finished).toEqual([]);
    const third = await result({ DialStatus: 'no-answer' });
    expect(third).toContain(MESSAGE_LINE);
    expect(reached).toEqual(['no', 'no']);
  });

  it('the second phone can take the call', async () => {
    const { event, result, reached } = await dialling({
      putThrough: async () => ({ ringSeconds: 20, next: true }),
      forwardTargets: {
        resolve: async () => ({ id: 'desk', label: 'Desk', e164: OPERATOR }),
        after: async () => ({ id: 'studio', label: 'Studio', e164: '+13035550143' }),
      },
    });
    expect(await result({ DialStatus: 'busy' })).toContain('<Dial');
    for (const action of ['answer', 'connected']) await event(action);
    expect(await result({ DialStatus: 'completed' })).toBe('<Response><Hangup/></Response>');
    expect(reached).toEqual(['no', 'yes']);
  });

  it('waits a moment for the event when the result arrives first, and no longer', async () => {
    const first = await dialling();
    await first.event('answer');
    const answered = first.post('result', { DialStatus: 'completed', CallStatus: 'in-progress' });
    await vi.waitFor(() => expect(first.activeTimers()).toBe(1));
    first.elapse(1499);
    expect(first.reached).toEqual([]);
    // The carrier's second post of the same result changes nothing.
    expect(String((await first.post('result', { DialStatus: 'completed' }))?.body)).toContain('<Hangup/>');
    await first.event('connected');
    expect(String((await answered)?.body)).toBe('<Response><Hangup/></Response>');
    expect(first.reached).toEqual(['yes']);
    expect(first.activeTimers()).toBe(0);
  });

  it('a service that stops during the wait records no second result', async () => {
    const { post, activeTimers, elapse, channel, reached, finished } = await dialling();
    const answered = post('result', { DialStatus: 'completed', CallStatus: 'in-progress' });
    await vi.waitFor(() => expect(activeTimers()).toBe(1));
    await channel.stop();
    elapse(1500);
    expect(String((await answered)?.body)).toContain('<Hangup/>');
    expect(reached).toEqual([]);
    expect(finished).toHaveLength(1);
  });

  it('a service that stops while the phone rings says that nobody took it, unless somebody did (PANT-4292)', async () => {
    const rings = await dialling();
    await rings.channel.stop();
    expect(rings.finished).toMatchObject([{ by: 'forward_result', result: { targetId: 'desk', reached: 'no' } }]);
    const taken = await dialling();
    for (const action of ['answer', 'connected']) await taken.event(action);
    await taken.channel.stop();
    expect(taken.finished).toMatchObject([{ by: 'forward_result', result: { reached: 'yes' } }]);
  });

  it('logs event names and statuses, and never a number, an id or what was pressed', async () => {
    const { id, event, result, logged } = await dialling();
    await event('answer', { DialBLegStatus: 'answer' });
    await event('digits', { DialDigitsMatch: '7391' });
    await event('+13035550142');
    await result({ DialStatus: 'completed', DialHangupCause: 'NORMAL_CLEARING', DialRingStatus: '13035550142' });
    const text = logged.join('\n');
    expect(text).toContain('Plivo dial event {"dialEvent":"answer","legStatus":"answer"}');
    expect(text).toContain('"dialEvents":"answer digits other","taken":false');
    expect(text).toContain('"dialStatus":"completed"');
    expect(text).toContain('"hangupCause":"NORMAL_CLEARING"');
    expect(text).toContain('"ringStatus":"other"');
    expect(text).not.toContain(id);
    expect(text).not.toMatch(/\d{4}/);
  });

  it('keys pressed around the acceptance do not matter, and a status that is not a word is not kept', () => {
    expect(provesTaken(['answer', 'digits', 'connected', 'digits', 'hangup'])).toBe(true);
    expect(provesTaken(['answer', 'digits', 'hangup'])).toBe(false);
    expect(statusWord('no-answer')).toBe('no-answer');
    expect(statusWord('+13035550142')).toBe('other');
    expect(statusWord(null)).toBe('none');
  });
});
