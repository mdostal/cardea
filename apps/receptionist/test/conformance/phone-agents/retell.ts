// `phone_agent.retell` under the conformance suite: the real descriptor and adapter against the fake Retell server.
import { type Scope, Secret } from '@cardea/conversation';
import { retellDescriptor } from '../../../src/adapters/phone-agent/retell/descriptor.js';
import { RETELL_ID } from '../../../src/adapters/phone-agent/retell/settings.js';
import { SIGNATURE_HEADER } from '../../../src/adapters/phone-agent/retell/signature.js';
import type { PhoneAgentCall, PhoneAgentInstance } from '../../../src/contracts/phone-agent.js';
import {
  FAKE_RETELL_KEY,
  FAKE_RETELL_NUMBER,
  retellEndedBody,
  retellQuestionBody,
  retellSignature,
  startFakeRetell,
} from '../../support/fake-retell.js';
import type { PhoneAgentSubject, ProviderRequest, Signing } from '../phone-agent.suite.js';

function scopeWith(key: string): Scope {
  const kv = new Map<string, string>();
  return {
    id: 'front',
    displayName: 'Front desk',
    dir: '',
    storage: {
      async set(k: string, v: string) {
        kv.set(k, v);
      },
      async get(k: string) {
        return kv.get(k);
      },
      async delete(k: string) {
        kv.delete(k);
      },
    },
    secrets: {
      async get() {
        return Secret.of(key);
      },
      async set() {},
      async delete() {},
    },
  } as Scope;
}

function signed(body: string, signing: Signing, atMs: number): ProviderRequest {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (signing === 'signed') headers[SIGNATURE_HEADER] = retellSignature(body, atMs);
  if (signing === 'wrong') headers[SIGNATURE_HEADER] = retellSignature(body, atMs, 'key_some_other_account_000000');
  if (signing === 'old') headers[SIGNATURE_HEADER] = retellSignature(body, atMs - 6 * 60_000);
  return { headers, rawBody: Buffer.from(body) };
}

const callBody = (call: PhoneAgentCall) => ({
  call_id: call.callId,
  agent_id: call.agentId,
  ...(call.from === undefined ? {} : { from_number: call.from }),
  ...(call.startedAt === undefined ? {} : { start_timestamp: call.startedAt }),
  ...(call.endedAt === undefined ? {} : { end_timestamp: call.endedAt }),
  ...(call.reason === undefined ? {} : { disconnection_reason: call.reason }),
  transcript_object: call.transcript.map((l) => ({ role: l.role === 'caller' ? 'user' : 'agent', content: l.text })),
});

export const subject: PhoneAgentSubject = {
  id: RETELL_ID,
  async create() {
    const fake = await startFakeRetell();
    const instance = (await retellDescriptor().create(scopeWith(FAKE_RETELL_KEY), {
      base_url: fake.baseUrl,
      number: FAKE_RETELL_NUMBER,
    })) as PhoneAgentInstance;
    return {
      adapterId: RETELL_ID,
      instance,
      number: FAKE_RETELL_NUMBER,
      question: (q, signing, atMs) => signed(retellQuestionBody({ ...q }), signing, atMs),
      ended: (call, signing, atMs) => signed(retellEndedBody(callBody(call)), signing, atMs),
      holdCall: (call) => {
        fake.calls.set(call.callId, callBody(call));
      },
      agentCount: () => fake.agents.size,
      answering: (number) => fake.numbers.get(number),
      sent: () => fake.sent(),
      callFetches: () => fake.requests.filter((r) => r.path.startsWith('/v2/get-call/')).length,
      setDown: (down) => {
        fake.down = down;
      },
      dispose: () => fake.close(),
    };
  },
};
