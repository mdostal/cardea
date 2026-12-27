// The Retell AI adapter for the `phone_agent` capability (s28-phone-agent). Everything that is the service's own
// lives here: its paths, field names, signature and call shape. The core in src/phone-agent/ never sees them.
//
// Read on 2026-12-27 (docs.retellai.com):
// - Bearer key. POST /create-retell-llm {general_prompt, begin_message, start_speaker, general_tools} → {llm_id};
//   POST /create-agent {response_engine: {type: 'retell-llm', llm_id}, voice_id, webhook_url, webhook_events,
//   max_call_duration_ms, data_storage_retention_days} → {agent_id}. PATCH /update-retell-llm/{id} and
//   PATCH /update-agent/{id} take the same fields; a list replaces the stored list.
// - A custom tool is {type: 'custom', name, description, url, parameters, timeout_ms, max_retry}; the service posts
//   {name, call, args} to its url and reads the reply as text.
// - `call_ended` posts {event, call}; call has call_id, agent_id, from_number, to_number, start_timestamp,
//   end_timestamp, disconnection_reason, transcript_object[{role: agent|user|transfer_target, content}], and is sent
//   again up to 3 times, in any order. GET /v2/get-call/{id} returns the same call; call_cost.combined_cost is cents.
// - PATCH /update-phone-number/{number} {inbound_agents: [{agent_id, weight}]}. GET /list-phone-numbers,
//   GET /list-voices. Cardea never buys a number.
// - Assumed, not verified: DELETE /delete-agent/{id} and DELETE /delete-retell-llm/{id} (docs/live-checks.yaml).
import type { Secret } from '@cardea/conversation';
import {
  PHONE_AGENT_ANSWER_TIMEOUT_MS,
  PHONE_AGENT_QUESTIONS,
  type PhoneAgentAdapter,
  type PhoneAgentCall,
  type PhoneAgentEvent,
  type PhoneAgentLine,
  type PhoneAgentNumber,
  type PhoneAgentQuestion,
  type PhoneAgentSpec,
  type PhoneAgentVoice,
  type PublishedAgent,
  type RemovalReport,
} from '../../../contracts/phone-agent.js';
import { SIGNATURE_HEADER, verifySignature } from './signature.js';

/** The longest one request to the service may take. */
export const RETELL_REQUEST_TIMEOUT_MS = 15_000;
const MAX_ID = 128;
const MAX_LINES = 2_000;
const MAX_LINE = 4_000;
const MAX_BODY = 2 * 1024 * 1024;

export class RetellError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'RetellError';
  }
}

export interface RetellClientDeps {
  baseUrl: string;
  apiKey: Secret | undefined;
  /** Replaces the global `fetch`; tests pass a stub or point baseUrl at a stand-in server. */
  fetchImpl?: typeof fetch | undefined;
  timeoutMs?: number;
}

type Json = Record<string, unknown>;

const isRecord = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A provider id: short, plain, never anything that could change a path. */
function idOf(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_ID && /^[A-Za-z0-9_.:-]+$/.test(value)
    ? value
    : undefined;
}

function phoneOf(value: unknown): string | undefined {
  return typeof value === 'string' && /^\+?[0-9]{3,16}$/.test(value) ? value : undefined;
}

function msOf(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

function questionOf(value: unknown): PhoneAgentQuestion | undefined {
  return (PHONE_AGENT_QUESTIONS as readonly unknown[]).includes(value) ? (value as PhoneAgentQuestion) : undefined;
}

function parse(raw: Buffer): Json | undefined {
  if (raw.length === 0 || raw.length > MAX_BODY) return undefined;
  try {
    const value: unknown = JSON.parse(raw.toString('utf8'));
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** The service's call object, read into the capability's shape. `undefined` when it lacks its two ids. */
export function readRetellCall(value: unknown): PhoneAgentCall | undefined {
  if (!isRecord(value)) return undefined;
  const callId = idOf(value.call_id);
  const agentId = idOf(value.agent_id);
  if (callId === undefined || agentId === undefined) return undefined;
  const transcript: PhoneAgentLine[] = [];
  if (Array.isArray(value.transcript_object)) {
    for (const line of value.transcript_object.slice(0, MAX_LINES)) {
      if (!isRecord(line) || typeof line.content !== 'string') continue;
      // A transfer target never speaks on these calls: Cardea's agent has no transfer tool.
      const role = line.role === 'agent' ? 'agent' : line.role === 'user' ? 'caller' : undefined;
      if (role === undefined) continue;
      const text = line.content.slice(0, MAX_LINE);
      if (text.trim() !== '') transcript.push({ role, text });
    }
  }
  const from = phoneOf(value.from_number);
  const to = phoneOf(value.to_number);
  const startedAt = msOf(value.start_timestamp);
  const endedAt = msOf(value.end_timestamp);
  const reason =
    typeof value.disconnection_reason === 'string' && /^[a-z0-9_]{1,64}$/.test(value.disconnection_reason)
      ? value.disconnection_reason
      : undefined;
  const cost = isRecord(value.call_cost) ? value.call_cost.combined_cost : undefined;
  const costCents = typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 ? cost : undefined;
  return {
    callId,
    agentId,
    transcript,
    ...(from === undefined ? {} : { from }),
    ...(to === undefined ? {} : { to }),
    ...(startedAt === undefined ? {} : { startedAt }),
    ...(endedAt === undefined ? {} : { endedAt }),
    ...(reason === undefined ? {} : { reason }),
    ...(costCents === undefined ? {} : { costCents }),
  };
}

/** Reads a signed body into a question or an ended call. */
export function readRetellEvent(raw: Buffer): PhoneAgentEvent | undefined {
  const body = parse(raw);
  if (body === undefined) return undefined;
  if (body.event === 'call_ended') {
    const call = readRetellCall(body.call);
    return call === undefined ? undefined : { kind: 'ended', call };
  }
  if (body.event !== undefined) return undefined;
  const question = questionOf(body.name);
  if (question === undefined || !isRecord(body.call)) return undefined;
  const callId = idOf(body.call.call_id);
  const agentId = idOf(body.call.agent_id);
  if (callId === undefined || agentId === undefined) return undefined;
  const from = phoneOf(body.call.from_number);
  const args = isRecord(body.args) ? body.args : {};
  return { kind: 'question', callId, agentId, question, args, ...(from === undefined ? {} : { from }) };
}

/** The tool list the service stores with the agent's instructions. */
export function retellTools(spec: PhoneAgentSpec): Json[] {
  return spec.tools.map((tool) => ({
    type: 'custom',
    name: tool.name,
    description: tool.description,
    url: spec.askUrl,
    parameters: tool.parameters,
    timeout_ms: PHONE_AGENT_ANSWER_TIMEOUT_MS,
    max_retry: 0,
    speak_during_execution: false,
    speak_after_execution: true,
  }));
}

export function createRetellAdapter({
  baseUrl,
  apiKey,
  fetchImpl,
  timeoutMs = RETELL_REQUEST_TIMEOUT_MS,
}: RetellClientDeps): PhoneAgentAdapter {
  const root = baseUrl.replace(/\/+$/, '');

  async function call(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
    signal: AbortSignal,
    body?: unknown,
  ): Promise<unknown> {
    if (apiKey === undefined) throw new RetellError('no API key is saved');
    const late = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
    let response: Response;
    try {
      response = await (fetchImpl ?? fetch)(`${root}${path}`, {
        method,
        headers: {
          accept: 'application/json',
          authorization: `Bearer ${apiKey.reveal()}`,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        // The key goes to this host and no other.
        redirect: 'error',
        signal: late,
      });
    } catch {
      throw new RetellError(late.aborted ? 'Retell did not answer in time' : 'Retell could not be reached');
    }
    if (!response.ok) {
      // What the service wrote about an error is not passed on: it could carry anything.
      await response.body?.cancel().catch(() => {});
      throw new RetellError(`Retell refused the request (HTTP ${response.status})`, response.status);
    }
    const text = await response.text().catch(() => '');
    if (text === '') return undefined;
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new RetellError('Retell answered with something that is not JSON');
    }
  }

  const llmBody = (spec: PhoneAgentSpec): Json => ({
    general_prompt: spec.instructions,
    begin_message: spec.openingLine,
    start_speaker: 'agent',
    general_tools: retellTools(spec),
  });

  const agentBody = (spec: PhoneAgentSpec): Json => ({
    agent_name: 'Cardea receptionist',
    ...(spec.voiceId === undefined ? {} : { voice_id: spec.voiceId }),
    webhook_url: spec.endedUrl,
    webhook_events: ['call_ended'],
    max_call_duration_ms: spec.maxCallSeconds * 1000,
    data_storage_retention_days: spec.retentionDays,
  });

  const number = (value: string): string => {
    if (!/^\+[1-9][0-9]{6,14}$/.test(value)) throw new RetellError('the number is not in E.164');
    return encodeURIComponent(value);
  };

  return {
    async check(signal) {
      try {
        await call('GET', '/list-voices', signal);
        return { ok: true };
      } catch (error) {
        const status = error instanceof RetellError ? error.status : undefined;
        const reason =
          status === 401 || status === 403
            ? 'Retell did not accept the API key'
            : error instanceof RetellError
              ? error.message
              : 'Retell could not be reached';
        return { ok: false, reason };
      }
    },

    async voices(signal) {
      const list = await call('GET', '/list-voices', signal);
      const voices: PhoneAgentVoice[] = [];
      for (const voice of Array.isArray(list) ? list.slice(0, 500) : []) {
        if (!isRecord(voice)) continue;
        const id = idOf(voice.voice_id);
        if (id === undefined) continue;
        const name = typeof voice.voice_name === 'string' ? voice.voice_name.slice(0, 80) : id;
        voices.push({ id, name });
      }
      return voices;
    },

    async numbers(signal) {
      const list = await call('GET', '/list-phone-numbers', signal);
      const numbers: PhoneAgentNumber[] = [];
      for (const entry of Array.isArray(list) ? list.slice(0, 500) : []) {
        if (!isRecord(entry)) continue;
        const value = phoneOf(entry.phone_number);
        if (value === undefined) continue;
        const inbound = Array.isArray(entry.inbound_agents) ? entry.inbound_agents[0] : undefined;
        const agentId = idOf(isRecord(inbound) ? inbound.agent_id : entry.inbound_agent_id);
        numbers.push({ number: value, ...(agentId === undefined ? {} : { agentId }) });
      }
      return numbers;
    },

    async publish(spec, existing, signal) {
      const llmId = existing?.parts.llmId;
      if (existing !== undefined && llmId !== undefined) {
        await call('PATCH', `/update-retell-llm/${encodeURIComponent(llmId)}`, signal, llmBody(spec));
        await call('PATCH', `/update-agent/${encodeURIComponent(existing.agentId)}`, signal, agentBody(spec));
        return existing;
      }
      const llm = await call('POST', '/create-retell-llm', signal, llmBody(spec));
      const newLlm = idOf(isRecord(llm) ? llm.llm_id : undefined);
      if (newLlm === undefined) throw new RetellError('Retell did not return the new instructions id');
      let created: unknown;
      try {
        created = await call('POST', '/create-agent', signal, {
          ...agentBody(spec),
          response_engine: { type: 'retell-llm', llm_id: newLlm },
        });
      } catch (error) {
        await call('DELETE', `/delete-retell-llm/${encodeURIComponent(newLlm)}`, signal).catch(() => {});
        throw error;
      }
      const agentId = idOf(isRecord(created) ? created.agent_id : undefined);
      if (agentId === undefined) throw new RetellError('Retell did not return the new agent id');
      return { agentId, parts: { llmId: newLlm } };
    },

    async attach(agent, value, signal) {
      await call('PATCH', `/update-phone-number/${number(value)}`, signal, {
        inbound_agents: [{ agent_id: agent.agentId, weight: 1 }],
      });
    },

    async detach(value, signal) {
      await call('PATCH', `/update-phone-number/${number(value)}`, signal, { inbound_agents: [] });
    },

    async remove(agent: PublishedAgent, value, signal): Promise<RemovalReport> {
      const left: string[] = [];
      let detached = value === undefined;
      if (value !== undefined) {
        try {
          await call('PATCH', `/update-phone-number/${number(value)}`, signal, { inbound_agents: [] });
          detached = true;
        } catch {
          left.push(`the number ${value} still answers with agent ${agent.agentId}`);
        }
      }
      let deleted = false;
      try {
        await call('DELETE', `/delete-agent/${encodeURIComponent(agent.agentId)}`, signal);
        deleted = true;
      } catch (error) {
        if (error instanceof RetellError && error.status === 404) deleted = true;
        else left.push(`the agent ${agent.agentId}`);
      }
      const llmId = agent.parts.llmId;
      if (llmId !== undefined) {
        try {
          await call('DELETE', `/delete-retell-llm/${encodeURIComponent(llmId)}`, signal);
        } catch (error) {
          if (!(error instanceof RetellError && error.status === 404)) left.push(`the agent's instructions ${llmId}`);
        }
      }
      return { detached, deleted, left };
    },

    async verify(request) {
      return verifySignature(request.rawBody, request.headers[SIGNATURE_HEADER], apiKey?.reveal(), request.nowMs);
    },

    read(request) {
      return readRetellEvent(request.rawBody);
    },

    answer(text) {
      return { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8' }, body: text };
    },

    async fetchCall(callId, signal) {
      const id = idOf(callId);
      if (id === undefined) return undefined;
      try {
        return readRetellCall(await call('GET', `/v2/get-call/${encodeURIComponent(id)}`, signal));
      } catch (error) {
        if (error instanceof RetellError && error.status === 404) return undefined;
        throw error;
      }
    },
  };
}
