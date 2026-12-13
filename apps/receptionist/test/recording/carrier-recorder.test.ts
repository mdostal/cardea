// The carrier recorder (s1-recording-minimum): the two requests Cardea makes to record a call's
// audio on the carrier, start and stop, over a fake of the carrier's HTTP API; and the same thing
// through `cardea dev-phone` with `"recordAudio": true`, announcement first. No network.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Secret } from '@cardea/conversation';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { scriptedLlm } from '../../src/channels/scripted.js';
import {
  DEV_PHONE_ACCOUNT_ENV,
  DEV_PHONE_TOKEN_ENV,
  parseDevPhoneConfig,
  startDevPhone,
} from '../../src/phone/dev-launcher.js';
import { CallRecorderError, createTwilioRecorder, RECORDING_ANNOUNCEMENT } from '../../src/recording/index.js';
import { baseInput } from '../screening/fixtures.js';
import { FakeCarrier, TEST_AUTH_TOKEN, TEST_PUBLIC_URL } from '../support/fake-carrier.js';
import { loopbackTransport, waitFor } from '../support/fake-carrier-net.js';
import { SENTINEL_SID, SENTINEL_TOKEN } from '../support/fake-twilio-http.js';
import { fakeRecordingHttp } from './support.js';

const scratch = mkdtempSync(join(tmpdir(), 'cardea-recorder-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const credentials = async () => ({ accountSid: Secret.of(SENTINEL_SID), authToken: Secret.of(SENTINEL_TOKEN) });
const CALL = 'CA00000000000000000000000000000001';
const RECORDING = 'RE00000000000000000000000000000001';

describe('the carrier recorder', () => {
  it('starts and stops a call recording, and names failures without quoting the carrier', async () => {
    const fake = fakeRecordingHttp();
    const recorder = createTwilioRecorder({ credentials, httpClient: fake.http });

    expect(await recorder.start(CALL)).toEqual({ recordingId: RECORDING });
    await recorder.stop(CALL, RECORDING);
    expect(fake.requests.map((r) => [r.method, r.path])).toEqual([
      ['POST', `/2010-04-01/Accounts/${SENTINEL_SID}/Calls/${CALL}/Recordings.json`],
      ['POST', `/2010-04-01/Accounts/${SENTINEL_SID}/Calls/${CALL}/Recordings/${RECORDING}.json`],
    ]);
    expect(fake.requests[0]?.data).toEqual({ RecordingChannels: 'dual', RecordingTrack: 'both' });
    expect(fake.requests[1]?.data).toEqual({ Status: 'stopped' });

    // An id that is not an id never reaches the carrier.
    await expect(recorder.start('../Accounts')).rejects.toMatchObject({ kind: 'invalid' });
    await expect(recorder.stop(CALL, 'RE/../x')).rejects.toMatchObject({ kind: 'invalid' });
    expect(fake.requests).toHaveLength(2);

    // No account: a named failure, and no request.
    const unset = createTwilioRecorder({ credentials: async () => undefined, httpClient: fake.http });
    await expect(unset.start(CALL)).rejects.toMatchObject({ kind: 'not_configured' });
    expect(fake.requests).toHaveLength(2);

    // The carrier refuses or is down: the failure names neither a credential nor the carrier's words.
    for (const [status, kind] of [
      [403, 'refused'],
      [503, 'unavailable'],
    ] as const) {
      const failing = createTwilioRecorder({
        credentials,
        httpClient: fakeRecordingHttp({ start: status, stop: status }).http,
      });
      for (const attempt of [failing.start(CALL), failing.stop(CALL, RECORDING)]) {
        const error = await attempt.then(
          () => undefined,
          (e: unknown) => e,
        );
        expect(error).toBeInstanceOf(CallRecorderError);
        expect(error).toMatchObject({ kind });
        const message = (error as Error).message;
        for (const hidden of [SENTINEL_SID, SENTINEL_TOKEN, 'refused by the fixture'])
          expect(message).not.toContain(hidden);
      }
    }
    // A recording that is already gone (the call ended) is a stop that worked.
    const gone = createTwilioRecorder({ credentials, httpClient: fakeRecordingHttp({ stop: 404 }).http });
    await expect(gone.stop(CALL, RECORDING)).resolves.toBeUndefined();
  });

  it('cardea dev-phone records audio only when its config says so, announcement first', async () => {
    expect(parseDevPhoneConfig(baseInput()).recordAudio).toBe(false);
    const config = join(scratch, 'recorded.json');
    writeFileSync(config, JSON.stringify({ screening: baseInput(), recordAudio: true }));
    const model = () => ({
      llm: scriptedLlm([
        { say: 'Thank you. What is the call about?', action: null },
        { say: 'Of course. The recording has stopped.', action: null },
      ]),
      secrets: [],
      names: [],
    });
    const io = { write: () => {}, model, listen: { host: '127.0.0.1', port: 0 } };

    // Recording audio needs the carrier account id, from the environment, never a flag.
    await expect(
      startDevPhone({ config, publicUrl: TEST_PUBLIC_URL }, { ...io, env: { [DEV_PHONE_TOKEN_ENV]: TEST_AUTH_TOKEN } }),
    ).rejects.toThrow(new RegExp(DEV_PHONE_ACCOUNT_ENV));

    const fake = fakeRecordingHttp();
    const phone = await startDevPhone(
      { config, publicUrl: TEST_PUBLIC_URL },
      {
        ...io,
        env: { [DEV_PHONE_TOKEN_ENV]: TEST_AUTH_TOKEN, [DEV_PHONE_ACCOUNT_ENV]: SENTINEL_SID },
        recorderHttp: fake.http,
      },
    );
    cleanups.push(() => phone.close());
    const transport = loopbackTransport(phone.localUrl);
    cleanups.push(() => transport.close());
    const carrier = new FakeCarrier({ transport, routeId: phone.routeId });

    const call = await carrier.call();
    expect(call.relayNode?.attrs.welcomeGreeting?.startsWith(RECORDING_ANNOUNCEMENT)).toBe(true);
    expect(call.relayNode?.attrs.welcomeGreetingInterruptible).toBe('none');
    const relay = await call.connect();
    // Nothing is recorded while the announcement is spoken.
    expect(fake.requests).toEqual([]);

    relay.say('Hello, my name is Riley Sample.');
    await waitFor(() => relay.texts().length === 1 && fake.requests.length === 1);
    expect(fake.requests[0]?.path).toMatch(new RegExp(`/Calls/${call.callSid}/Recordings\\.json$`));

    relay.say('Please stop recording.');
    await waitFor(() => relay.texts().length === 2 && fake.requests.length === 2);
    expect(fake.requests[1]).toMatchObject({ method: 'POST', data: { Status: 'stopped' } });
    expect(fake.requests[1]?.path).toMatch(new RegExp(`/Calls/${call.callSid}/Recordings/${RECORDING}\\.json$`));

    // The call ends: no third request, the recording was already stopped.
    await phone.close();
    await waitFor(() => !relay.isOpen());
    expect(fake.requests).toHaveLength(2);
  });
});
