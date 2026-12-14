// J3.104: the service is told the link, the name, where to send what it hears, and to keep nothing.
import { describe, expect, it } from 'vitest';
import { botName } from '../../../src/adapters/channel/meet-hosted/joiner.js';
import { SILENT_MP3 } from '../../../src/adapters/channel/meet-hosted/sound.js';
import { EVENT_URL, hostedRig, MEETING, OWN_NAME, TARGET } from './rig.js';

describe('asking for a bot (J3.104)', () => {
  it('the service is told only what it needs', async () => {
    const rig = hostedRig();
    expect((await rig.join()).state).toBe('joined');
    const [create, ...more] = rig.service.to('POST', '/bot/');
    if (create === undefined) throw new Error('nothing was asked');
    expect(more).toEqual([]);
    expect(create.body).toEqual({
      meeting_url: TARGET.link,
      bot_name: OWN_NAME,
      metadata: { cardea_meeting: MEETING },
      automatic_audio_output: { in_call_recording: { data: { kind: 'mp3', b64_data: SILENT_MP3 } } },
      automatic_leave: { in_call_recording_timeout: 61 * 60 },
      recording_config: {
        retention: null,
        video_mixed_mp4: null,
        transcript: { provider: { recallai_streaming: { mode: 'prioritize_low_latency', language_code: 'en' } } },
        realtime_endpoints: [
          {
            type: 'webhook',
            url: EVENT_URL,
            events: ['transcript.data', 'participant_events.join', 'participant_events.leave'],
          },
        ],
      },
    });
    expect(create.headers['idempotency-key']).toBe(MEETING);
  });

  it('a long name keeps the part that says what it is', () => {
    const name = `${'Example Desk of a Very Long Name '.repeat(3)}Indeed (AI assistant)`;
    expect(name.length).toBeGreaterThan(100);
    expect(botName(name)).toMatch(/^Example Desk .*[^ ] \(AI assistant\)$/);
    expect(botName(name).length).toBeLessThanOrEqual(100);
    expect(botName(OWN_NAME)).toBe(OWN_NAME);
  });

  it('without a public address, a key or a signing secret nothing is asked', async () => {
    const hidden = hostedRig({ eventUrl: async () => undefined });
    expect(await hidden.join()).toEqual({ state: 'failed', reason: 'unreachable' });
    for (const missing of [{ apiKey: undefined }, { signingSecret: undefined }]) {
      const rig = hostedRig(missing);
      expect(rig.joiner.canJoin(TARGET)).toBe(false);
      expect((await rig.join()).state).toBe('failed');
      expect(rig.service.requests).toEqual([]);
    }
    expect(hidden.service.requests).toEqual([]);
  });
});
