// Builds the Twilio numbers adapter over the fake HTTP client with the sentinel credentials.
import { Secret } from '@cardea/conversation';
import { createTwilioNumbers } from '../../../src/adapters/numbers/twilio/adapter.js';
import { createTwilioClient } from '../../../src/adapters/numbers/twilio/client.js';
import {
  createFakeTwilioHttp,
  type FakeTwilioHttp,
  type FakeTwilioOptions,
  SENTINEL_SID,
  SENTINEL_TOKEN,
} from '../../support/fake-twilio-http.js';

export function twilioOverFake(opts: FakeTwilioOptions = {}) {
  const http: FakeTwilioHttp = createFakeTwilioHttp(opts);
  const logs: string[] = [];
  const client = createTwilioClient({
    accountSid: Secret.of(SENTINEL_SID),
    authToken: Secret.of(SENTINEL_TOKEN),
    httpClient: http,
    log: (line) => logs.push(line),
  });
  return { http, logs, numbers: createTwilioNumbers(client) };
}
