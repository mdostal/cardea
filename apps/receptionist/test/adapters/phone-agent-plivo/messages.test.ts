// PANT-3647: what `phone_agent.plivo` tells the operator when Plivo says no. The key check names the account kinds
// the Agents API refuses (subaccounts and the India region get 403), and a publish Plivo refuses with 422 is said in
// plain words with the node and field, and the builder page to look at. Fake ids only.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { type Scope, Secret } from '@cardea/conversation';
import { afterEach, expect, it } from 'vitest';
import { plivoAgentDescriptor } from '../../../src/adapters/phone-agent/plivo/descriptor.js';
import { PLIVO_AUTH_ID, PLIVO_AUTH_TOKEN } from '../../../src/adapters/phone-agent/plivo/settings.js';
import type { PhoneAgentInstance, PhoneAgentSpec } from '../../../src/contracts/phone-agent.js';
import { PHONE_AGENT_TOOLS } from '../../../src/phone-agent/brief.js';
import {
  FAKE_PLIVO_AUTH_ID,
  FAKE_PLIVO_AUTH_TOKEN,
  FAKE_PLIVO_NUMBER,
  type FakePlivo,
  startFakePlivo,
} from '../../support/fake-plivo-agents.js';

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

function scope(): Scope {
  const secrets = new Map([
    [PLIVO_AUTH_ID, FAKE_PLIVO_AUTH_ID],
    [PLIVO_AUTH_TOKEN, FAKE_PLIVO_AUTH_TOKEN],
  ]);
  return {
    id: 'front',
    displayName: 'Front desk',
    dir: '',
    storage: { get: async () => undefined, set: async () => {}, delete: async () => {} },
    secrets: {
      get: async (name: string) => (secrets.has(name) ? Secret.of(secrets.get(name) as string) : undefined),
      set: async (name: string, value: Secret) => {
        secrets.set(name, value.reveal());
      },
      delete: async (name: string) => {
        secrets.delete(name);
      },
    },
  } as unknown as Scope;
}

async function instanceAt(baseUrl: string): Promise<PhoneAgentInstance> {
  return (await plivoAgentDescriptor().create(scope(), {
    base_url: baseUrl,
    number: FAKE_PLIVO_NUMBER,
  })) as PhoneAgentInstance;
}

/** A server that answers every request with one status, as Plivo does for an account its Agents API refuses. */
async function answering(status: number): Promise<string> {
  const server = createServer((_req, res) => {
    res.writeHead(status, { 'content-type': 'application/json' }).end('{"error":"forbidden"}');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  closers.push(() => new Promise((resolve) => server.close(() => resolve())));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const SPEC: PhoneAgentSpec = {
  instructions: 'Answer for Example Studio.',
  openingLine: 'This call is recorded and transcribed. Hello, Example Studio.',
  maxCallSeconds: 600,
  retentionDays: 30,
  tools: PHONE_AGENT_TOOLS,
  askUrl: 'https://cardea.example.com/hooks/r_test/ask',
  endedUrl: 'https://cardea.example.com/hooks/r_test/ended',
};

it('says a subaccount or an India-region account cannot use the Agents API (403)', async () => {
  const result = await (await instanceAt(await answering(403))).check(AbortSignal.timeout(5_000));
  expect(result.ok).toBe(false);
  expect(result.ok ? '' : result.reason).toMatch(/main account in Plivo's US region.*not a subaccount or an India/);
});

it('says the Auth ID and Auth Token were not accepted (401)', async () => {
  const result = await (await instanceAt(await answering(401))).check(AbortSignal.timeout(5_000));
  expect(result.ok ? '' : result.reason).toMatch(/did not accept the Auth ID and Auth Token/);
});

it('says in plain words which node and field Plivo refused to publish, and where to look', async () => {
  const fake: FakePlivo = await startFakePlivo();
  closers.push(() => fake.close());
  const instance = await instanceAt(fake.baseUrl);
  const first = await instance.publish(SPEC, undefined, AbortSignal.timeout(5_000));
  const nodes = fake.agents.get(first.agentId)?.nodes as { id: string; type: string }[];
  const ai = nodes.find((n) => n.type === 'ai_agent_v2') as { id: string };
  // Plivo names the node by the id Cardea gave it; Cardea says the node's name instead.
  fake.refusePublish = { error: [{ node_id: ai.id, field: 'instructions', message: 'must not be empty <b>' }] };
  const refused = await instance.publish(SPEC, first, AbortSignal.timeout(5_000)).then(
    () => '',
    (error: Error) => error.message,
  );
  // The markup Plivo echoed back is gone: the message is plain words.
  expect(refused).toBe(
    `Plivo would not publish the agent: node "Receptionist", field instructions; must not be empty b. Open https://cx.plivo.com/agent/builder/${first.agentId} to see it.`,
  );
  // A refused publish is not a published agent: Plivo counted none.
  expect(fake.agents.get(first.agentId)?.published).toBe(1);
});
