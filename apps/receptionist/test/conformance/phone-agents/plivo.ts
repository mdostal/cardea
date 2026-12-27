// `phone_agent.plivo` under the conformance suite (PANT-3647): the real descriptor and adapter against the fake Plivo
// server. Requests are built from the bodies Cardea itself sent to Plivo, with Plivo's variables filled in the way
// Plivo would, and carry the receptionist's generated key the way the agent's actions do.
import { type Scope, Secret } from '@cardea/conversation';
import { plivoAgentDescriptor } from '../../../src/adapters/phone-agent/plivo/descriptor.js';
import {
  ARGS_VARIABLE,
  askTemplate,
  endedTemplate,
  FROM_VARIABLE,
  RUN_VARIABLE,
} from '../../../src/adapters/phone-agent/plivo/flow.js';
import {
  PLIVO_ACTIONS_KEY,
  PLIVO_AGENT_ID,
  PLIVO_AUTH_ID,
  PLIVO_AUTH_TOKEN,
} from '../../../src/adapters/phone-agent/plivo/settings.js';
import type { PhoneAgentCall, PhoneAgentInstance, PhoneAgentQuestion } from '../../../src/contracts/phone-agent.js';
import {
  FAKE_PLIVO_AUTH_ID,
  FAKE_PLIVO_AUTH_TOKEN,
  FAKE_PLIVO_NUMBER,
  type FakePlivo,
  type FakePlivoRun,
  plivoStamp,
  startFakePlivo,
} from '../../support/fake-plivo-agents.js';
import type { PhoneAgentSubject, ProviderRequest, Signing } from '../phone-agent.suite.js';

const OLD_MS = 6 * 60_000;

function scopeWith(secrets: Map<string, string>): Scope {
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
      async get(name: string) {
        const value = secrets.get(name);
        return value === undefined ? undefined : Secret.of(value);
      },
      async set(name: string, value: Secret) {
        secrets.set(name, value.reveal());
      },
      async delete(name: string) {
        secrets.delete(name);
      },
    },
  } as unknown as Scope;
}

/** The body Cardea gave Plivo for this question's action, or the template when nothing was published yet. */
function storedAsk(fake: FakePlivo, agentId: string, question: PhoneAgentQuestion): string {
  const ai = fake.agents.get(agentId)?.nodes.find((n) => n.type === 'ai_agent_v2') as
    | { config?: { model?: { actions?: { name?: string; body?: string }[] } } }
    | undefined;
  return ai?.config?.model?.actions?.find((a) => a.name === question)?.body ?? askTemplate(question, agentId);
}

function storedEnded(fake: FakePlivo, agentId: string): string {
  const node = fake.agents.get(agentId)?.nodes.find((n) => n.type === 'http_request') as
    | { config?: { model?: { body?: string } } }
    | undefined;
  return node?.config?.model?.body ?? endedTemplate(agentId);
}

/** What Plivo does to a body before it sends it: its variables filled in. */
function fill(template: string, values: Record<string, string>): string {
  let body = template;
  for (const [name, value] of Object.entries(values)) body = body.split(name).join(value);
  return body;
}

export const subject: PhoneAgentSubject = {
  id: PLIVO_AGENT_ID,
  async create() {
    const fake = await startFakePlivo();
    const secrets = new Map<string, string>([
      [PLIVO_AUTH_ID, FAKE_PLIVO_AUTH_ID],
      [PLIVO_AUTH_TOKEN, FAKE_PLIVO_AUTH_TOKEN],
    ]);
    const instance = (await plivoAgentDescriptor().create(scopeWith(secrets), {
      base_url: fake.baseUrl,
      number: FAKE_PLIVO_NUMBER,
    })) as PhoneAgentInstance;
    const held = new Set<string>();

    const runsOf = (agentId: string) => {
      let runs = fake.runs.get(agentId);
      if (runs === undefined) {
        runs = new Map();
        fake.runs.set(agentId, runs);
      }
      return runs;
    };
    const putRun = (agentId: string, run: FakePlivoRun) => {
      if (!held.has(run.run_uuid)) runsOf(agentId).set(run.run_uuid, run);
    };
    const finishedRun = (call: PhoneAgentCall, endedAt: number): FakePlivoRun => ({
      run_uuid: call.callId,
      agent_uuid: call.agentId,
      status: 'completed',
      is_playground: false,
      ...(call.startedAt === undefined ? {} : { started_at: plivoStamp(call.startedAt) }),
      ended_at: plivoStamp(endedAt),
      logs: call.transcript.map((l) => ({ sender: l.role === 'caller' ? 'user' : 'agent', text: l.text })),
    });
    const request = (body: string, signing: Signing): ProviderRequest => {
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      const key = secrets.get(PLIVO_ACTIONS_KEY) ?? '';
      if (signing === 'signed' || signing === 'old') headers.authorization = `Bearer ${key}`;
      if (signing === 'wrong') headers.authorization = `Bearer ${'0'.repeat(64)}`;
      return { headers, rawBody: Buffer.from(body) };
    };

    return {
      adapterId: PLIVO_AGENT_ID,
      instance,
      number: FAKE_PLIVO_NUMBER,
      question: (q, signing, atMs) => {
        // The run is going on while the agent asks; an "old" request names a run that ended long ago.
        putRun(
          q.agentId,
          signing === 'old'
            ? finishedRun({ callId: q.callId, agentId: q.agentId, transcript: [] }, atMs - OLD_MS)
            : {
                run_uuid: q.callId,
                agent_uuid: q.agentId,
                status: 'in_progress',
                started_at: plivoStamp(atMs - 30_000),
              },
        );
        const body = fill(storedAsk(fake, q.agentId, q.question), {
          [RUN_VARIABLE]: q.callId,
          [FROM_VARIABLE]: q.from ?? '',
          [ARGS_VARIABLE]: JSON.stringify(q.args),
        });
        return request(body, signing);
      },
      ended: (call, signing, atMs) => {
        const endedAt = signing === 'old' ? atMs - OLD_MS : Math.min(call.endedAt ?? atMs, atMs);
        putRun(call.agentId, finishedRun(call, endedAt));
        return request(fill(storedEnded(fake, call.agentId), { [RUN_VARIABLE]: call.callId }), signing);
      },
      holdCall: (call) => {
        runsOf(call.agentId).set(call.callId, finishedRun(call, call.endedAt ?? Date.now()));
        held.add(call.callId);
      },
      agentCount: () => fake.agents.size,
      answering: (number) => fake.answering(number),
      sent: () => fake.sent(),
      callFetches: () => fake.requests.filter((r) => r.method === 'GET' && r.path.includes('/Run/')).length,
      setDown: (down) => {
        fake.down = down;
      },
      dispose: () => fake.close(),
    };
  },
};
