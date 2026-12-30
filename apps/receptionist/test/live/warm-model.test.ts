// The running service has a local model loaded before a caller needs it: when the service starts for a
// receptionist with a phone, and again as each call starts, because the server drops an idle model. No call waits for
// it or ends because of it.
import { afterEach, describe, expect, it } from 'vitest';
import { type LivePhone, livePhone, sayAll, until } from '../support/live-phone.js';

let phone: LivePhone | undefined;
afterEach(async () => {
  await phone?.close();
  phone = undefined;
});

describe('a model that has to be loaded', () => {
  it('is warmed at start and at every call, without holding the call up', async () => {
    const signals: AbortSignal[] = [];
    // It never finishes loading by itself: whatever waited for it would hang here.
    const warm = (signal: AbortSignal) =>
      new Promise<void>((_resolve, reject) => {
        signals.push(signal);
        signal.addEventListener('abort', () => reject(signal.reason));
      });
    phone = await livePhone({ warm });
    expect(signals).toHaveLength(1);

    phone.h.script([{ say: 'Thank you, Riley.', action: null }]);
    const call = await phone.carrier.call();
    const relay = await call.connect();
    await sayAll(relay, ['Hello, this is Riley Sample.']);
    expect(relay.texts().at(-1)?.token).toBe('Thank you, Riley. What is the call about?');
    expect(signals).toHaveLength(2);
    await call.hangUp();

    // Closing the service gives the load up.
    const { h } = phone;
    await phone.close();
    phone = undefined;
    expect(signals.every((signal) => signal.aborted)).toBe(true);
    expect(h.printed()).not.toContain('could not be loaded');
  });

  it('a failed load is a warning, and the call goes on', async () => {
    phone = await livePhone({ warm: () => Promise.reject(new Error('no such model')) });
    phone.h.script([{ say: 'Thank you, Riley.', action: null }]);
    const call = await phone.carrier.call();
    const relay = await call.connect();
    await sayAll(relay, ['Hello, this is Riley Sample.']);
    expect(relay.texts().at(-1)?.token).toBe('Thank you, Riley. What is the call about?');
    expect(phone.h.printed()).toContain('the model could not be loaded ahead of the first call');
    expect(phone.h.printed()).toContain('the model could not be loaded ahead of a conversation');
    await call.hangUp();
  });
});
