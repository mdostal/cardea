// S1.81: bind is idempotent and sets the voice URL method to POST.
import { describe, expect, it } from 'vitest';
import { twilioOverFake } from './helpers.js';

const NUMBER = { sid: 'PN00000000000000000000000000000001', phoneNumber: '+14155550100' };

describe('numbers.twilio bind', () => {
  it('bind is idempotent', async () => {
    const { http, numbers } = twilioOverFake({ owned: [NUMBER] });
    const first = { voiceUrl: 'https://one.example.com/voice', statusUrl: 'https://one.example.com/status' };

    await numbers.bind(NUMBER.sid, first);
    expect(http.calls('incoming.update')).toHaveLength(1);
    expect(http.calls('incoming.update')[0]?.data).toEqual({
      VoiceUrl: first.voiceUrl,
      VoiceMethod: 'POST',
      StatusCallback: first.statusUrl,
      StatusCallbackMethod: 'POST',
    });

    await numbers.bind(NUMBER.sid, first);
    expect(http.calls('incoming.update')).toHaveLength(1);

    await numbers.bind(NUMBER.sid, { voiceUrl: 'https://two.example.com/voice', statusUrl: first.statusUrl });
    expect(http.calls('incoming.update')).toHaveLength(2);
    expect(await numbers.list()).toEqual([
      { numberId: NUMBER.sid, e164: NUMBER.phoneNumber, boundTo: 'https://two.example.com/voice' },
    ]);
  });
});
