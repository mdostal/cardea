// M5.97: a recording the provider can delete is deleted there; one it cannot is counted and named.

import { Secret } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { createTwilioRecorder } from '../../src/recording/twilio-recorder.js';
import { call, PHONE, rig } from './support.js';

describe('recordings of an erased person (M5.97)', () => {
  it('recordings are erased or named', async () => {
    const r = await rig();
    await call(r, 1, PHONE, { channelId: 'channel.keeps', recordingId: 'REkept' });
    await call(r, 2, PHONE, { channelId: 'channel.deletes', recordingId: 'REgone' });
    await r.store.run(`update calls set more_audio_recording_ids = '["REgone2"]' where audio_recording_id = 'REgone'`);
    const deleted: string[] = [];
    const data = await r.open({
      erasers: (channelId) =>
        channelId === 'channel.deletes'
          ? {
              async delete(id) {
                deleted.push(id);
              },
            }
          : {},
    });
    const result = await data.forget({ phone: PHONE }, { actor: 'operator', via: 'cli' });
    await data.close();
    expect(deleted).toEqual(['REgone', 'REgone2']);
    expect(result.recordings).toEqual({ deleted: 2, held: 1 });
    expect(result.heldRecordingIds).toEqual(['REkept']);
    expect(result.notes.join(' ')).toContain('held by the provider and were not erased');
    expect(await r.store.all('select 1 from calls')).toEqual([]);
  });

  it('the carrier deletes a recording by its id; one already gone is done, a refusal is not', async () => {
    const requests: { method: string; uri: string }[] = [];
    let status = 204;
    const recorder = createTwilioRecorder({
      credentials: async () => ({
        accountSid: Secret.of('AC00000000000000000000000000000000'),
        authToken: Secret.of('placeholder'),
      }),
      httpClient: {
        async request(opts: { method: string; uri: string }) {
          requests.push({ method: opts.method, uri: opts.uri });
          return { statusCode: status, body: status === 204 ? '' : { status, message: 'x', code: 1 } };
        },
      } as never,
    });
    await recorder.delete?.('RE123');
    expect(requests[0]?.method.toUpperCase()).toBe('DELETE');
    expect(requests[0]?.uri).toMatch(/\/Recordings\/RE123\.json$/);
    status = 404;
    await expect(recorder.delete?.('RE123')).resolves.toBeUndefined();
    status = 403;
    await expect(recorder.delete?.('RE123')).rejects.toMatchObject({ kind: 'refused' });
    await expect(recorder.delete?.('../Calls')).rejects.toMatchObject({ kind: 'invalid' });
  });
});
