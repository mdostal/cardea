// The Plivo Agents adapter for the `phone_agent` capability (PANT-3647). Everything that is Plivo's own lives here
// and in flow.ts: its paths, field names, run shape and how its requests are known. The core in src/phone-agent/
// never sees them.
//
// Read on 2026-12-27 (plivo-agent-docs.mintlify.app, the plivo CLI and its plivo-cx-agents skill):
// - HTTP Basic (auth_id:auth_token) against https://api.plivo.com/v1/Account/<auth_id>/; the auth_id in the path must
//   be the one that signs in, or 401. A subaccount, an India-region account or one without AI agents gets 403. The
//   limit is 60 requests per 60 seconds.
// - POST AgentFlow/ {name, description, nodes, connections} → 201 {agent_uuid}. POST AgentFlow/<id>/ takes the full
//   graph (202), and `allow_node_deletion` lets it drop a node. POST AgentFlow/<id>/Publish → 202, or 422 with a
//   message that names the node and field (also when the agent is already ACTIVE). DELETE AgentFlow/<id>/ → 204.
// - GET AgentFlow/<id>/Run/<run>/ → {run_uuid, agent_uuid, status, started_at, ended_at, logs[]}; timestamps look
//   like "2026-08-10 09:15:00.000000+00:00"; the logs are "not a stable contract" and are read as best effort.
// - GET AgentFlow/<id>/Number/ lists the numbers on an agent ({objects: [{number: "1415..."}]}, no plus). There is
//   no documented call that puts a number on an agent: the console does it on the agent's Phone Numbers tab. An agent
//   has a Plivo application named after it, and a number answers with the application set as its app_id
//   (POST Number/<digits>/ {app_id}, a documented Numbers API call), so Cardea sets that and reads the agent's
//   numbers back; when the number still does not show, it names the console page.
// - An action or http_request can carry headers but is not signed. Each receptionist has its own generated key,
//   sent as a bearer header and compared in constant time; on top of that, every request names a run that Cardea
//   looks up at Plivo, and a run that is not this agent's, or ended more than five minutes ago, is refused.
import { createHash, timingSafeEqual } from 'node:crypto';
import type { Secret } from '@cardea/conversation';
import {
  PHONE_AGENT_QUESTIONS,
  type PhoneAgentAdapter,
  type PhoneAgentCall,
  type PhoneAgentEvent,
  type PhoneAgentLine,
  type PhoneAgentNumber,
  type PhoneAgentQuestion,
  type PhoneAgentRequest,
  type PhoneAgentVoice,
  type PublishedAgent,
  type RemovalReport,
} from '../../../contracts/phone-agent.js';
import { ACTIONS_HEADER, type FlowIds, flowIds, idParts, NODE_NAMES, plivoFlow } from './flow.js';
import { PLIVO_BUILDER_URL } from './settings.js';

/** The longest one request to Plivo may take. */
export const PLIVO_REQUEST_TIMEOUT_MS = 15_000;
/** A request naming a run that ended longer ago than this is refused: it is old, or replayed. */
export const PLIVO_RUN_MAX_AGE_MS = 5 * 60_000;
/** The one voice entry: Plivo's agents speak with the voice chosen in Plivo's own builder. */
export const PLIVO_VOICE: PhoneAgentVoice = { id: 'plivo-default', name: "Plivo's own voice, set in Plivo's builder" };

const MAX_LINES = 2_000;
const MAX_LINE = 4_000;
const MAX_BODY = 2 * 1024 * 1024;
const MAX_PAGES = 25;
const CACHE_SIZE = 200;
const CACHE_MS = 30 * 60_000;
const TERMINAL = new Set(['COMPLETED', 'FAILED', 'EXPIRED']);
const AGENT_SPEAKERS = new Set(['agent', 'assistant', 'ai', 'bot']);
const CALLER_SPEAKERS = new Set(['user', 'caller', 'customer', 'human']);

export class PlivoAgentError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    /** Plivo's answer to a refused request, kept for reading here only; never passed on as it is. */
    readonly answer?: unknown,
  ) {
    super(message);
    this.name = 'PlivoAgentError';
  }
}

export interface PlivoClientDeps {
  baseUrl: string;
  authId: Secret | undefined;
  authToken: Secret | undefined;
  /** This receptionist's own key, sent with every request its agent makes to Cardea. */
  actionsKey: Secret | undefined;
  fetchImpl?: typeof fetch | undefined;
  timeoutMs?: number;
}

type Json = Record<string, unknown>;

const isRecord = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A Plivo id: plain, never anything that could change a path (no dots, no slashes). */
function idOf(value: unknown): string | undefined {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value) ? value : undefined;
}

function phoneOf(value: unknown): string | undefined {
  if (typeof value !== 'string' || !/^\+?[0-9]{7,16}$/.test(value)) return undefined;
  return value.startsWith('+') ? value : `+${value}`;
}

function questionOf(value: unknown): PhoneAgentQuestion | undefined {
  return (PHONE_AGENT_QUESTIONS as readonly unknown[]).includes(value) ? (value as PhoneAgentQuestion) : undefined;
}

/** "2026-08-10 09:15:00.000000+00:00" (or ISO 8601) in ms; `undefined` for anything else. */
export function plivoTime(value: unknown): number | undefined {
  if (typeof value !== 'string') return undefined;
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:?\d{2})?$/.exec(value.trim());
  if (m === null) return undefined;
  const ms = (m[3] ?? '').padEnd(3, '0').slice(0, 3);
  const zone = m[4] === undefined || m[4] === 'Z' ? 'Z' : m[4].replace(/^([+-]\d{2})(\d{2})$/, '$1:$2');
  const at = Date.parse(`${m[1]}T${m[2]}.${ms}${zone}`);
  return Number.isFinite(at) ? at : undefined;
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

/** Constant time, whatever the lengths: both sides are hashed first. */
function sameKey(given: string, expected: string): boolean {
  const a = createHash('sha256').update(given).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

function textOf(entry: Json): string | undefined {
  for (const key of ['text', 'message', 'content'] as const) {
    if (typeof entry[key] === 'string') return entry[key] as string;
  }
  return undefined;
}

function speakerOf(entry: Json): PhoneAgentLine['role'] | undefined {
  for (const key of ['sender', 'role', 'speaker', 'from'] as const) {
    const value = entry[key];
    if (typeof value !== 'string') continue;
    const who = value.toLowerCase();
    if (AGENT_SPEAKERS.has(who)) return 'agent';
    if (CALLER_SPEAKERS.has(who)) return 'caller';
  }
  return undefined;
}

/** The said lines in a run's logs, best effort: Plivo says the log shape is not a stable contract. */
export function plivoTranscript(logs: unknown): PhoneAgentLine[] {
  const lines: PhoneAgentLine[] = [];
  if (!Array.isArray(logs)) return lines;
  for (const raw of logs.slice(0, MAX_LINES * 4)) {
    if (lines.length >= MAX_LINES) break;
    if (!isRecord(raw)) continue;
    const entry = isRecord(raw.data) && textOf(raw) === undefined ? { ...raw, ...raw.data } : raw;
    const role = speakerOf(entry);
    const text = textOf(entry);
    if (role === undefined || text === undefined) continue;
    const kept = text.slice(0, MAX_LINE);
    if (kept.trim() !== '') lines.push({ role, text: kept });
  }
  return lines;
}

interface RunSeen {
  readonly call: PhoneAgentCall;
  readonly terminal: boolean;
}

/** A run read into the capability's call shape. `endedAt` is `nowMs` for a run still going, so its end can be kept. */
export function readPlivoRun(value: unknown, agentId: string, runId: string, nowMs: number): RunSeen | undefined {
  if (!isRecord(value)) return undefined;
  const agent = value.agent_uuid;
  if (agent !== undefined && agent !== agentId) return undefined;
  const run = value.run_uuid;
  if (run !== undefined && run !== runId) return undefined;
  const status = typeof value.status === 'string' ? value.status.toUpperCase() : '';
  const terminal = TERMINAL.has(status);
  if (!terminal && status !== 'IN_PROGRESS' && status !== 'QUEUED') return undefined;
  const startedAt = plivoTime(value.started_at);
  const endedAt = terminal ? (plivoTime(value.ended_at) ?? startedAt) : nowMs;
  let from: string | undefined;
  let to: string | undefined;
  for (const key of ['from', 'from_number', 'caller']) from ??= phoneOf(value[key]);
  for (const key of ['to', 'to_number']) to ??= phoneOf(value[key]);
  const call: PhoneAgentCall = {
    callId: runId,
    agentId,
    transcript: plivoTranscript(value.logs),
    ...(from === undefined ? {} : { from }),
    ...(to === undefined ? {} : { to }),
    ...(startedAt === undefined ? {} : { startedAt }),
    ...(endedAt === undefined ? {} : { endedAt }),
    ...(terminal ? { reason: status.toLowerCase() } : {}),
  };
  return { call, terminal };
}

/** Plivo's words about a refused publish, cut to plain characters, with Cardea's node names for its own ids. */
export function publishProblem(answer: unknown, ids: FlowIds): string {
  const found: string[] = [];
  const collect = (value: unknown, depth: number): void => {
    if (found.length >= 6 || depth > 3) return;
    if (typeof value === 'string') found.push(value);
    else if (Array.isArray(value)) for (const v of value.slice(0, 6)) collect(v, depth + 1);
    else if (isRecord(value)) {
      const node = value.node_name ?? value.node ?? value.node_id;
      const field = value.field ?? value.field_name;
      if (typeof node === 'string' || typeof field === 'string') {
        found.push(
          [typeof node === 'string' ? `node ${node}` : '', typeof field === 'string' ? `field ${field}` : '']
            .filter(Boolean)
            .join(', '),
        );
      }
      for (const key of ['error', 'errors', 'message', 'detail', 'details', 'non_field_errors']) {
        if (key in value) collect(value[key], depth + 1);
      }
    }
  };
  collect(answer, 0);
  let text = found.join('; ');
  const names: [string, string][] = [
    [ids.start, NODE_NAMES.start],
    [ids.ai, NODE_NAMES.ai],
    [ids.ended, NODE_NAMES.ended],
    [ids.end, NODE_NAMES.end],
  ];
  for (const [id, name] of names) text = text.split(id).join(`"${name}"`);
  text = text
    .replace(/[^A-Za-z0-9 _.,:;'"()-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > 240 ? `${text.slice(0, 239)}…` : text;
}

/** A small store with a size cap and an age limit, on its own clock (request times come from elsewhere). */
class Recent<V> {
  readonly #items = new Map<string, { value: V; at: number }>();
  get(key: string, now = Date.now()): V | undefined {
    const item = this.#items.get(key);
    if (item === undefined) return undefined;
    if (now - item.at > CACHE_MS) {
      this.#items.delete(key);
      return undefined;
    }
    return item.value;
  }
  set(key: string, value: V, now = Date.now()): void {
    this.#items.delete(key);
    this.#items.set(key, { value, at: now });
    while (this.#items.size > CACHE_SIZE) {
      const oldest = this.#items.keys().next().value;
      if (oldest === undefined) break;
      this.#items.delete(oldest);
    }
  }
  clear(): void {
    this.#items.clear();
  }
}

export function createPlivoAgentAdapter({
  baseUrl,
  authId,
  authToken,
  actionsKey,
  fetchImpl,
  timeoutMs = PLIVO_REQUEST_TIMEOUT_MS,
}: PlivoClientDeps): PhoneAgentAdapter {
  const root = baseUrl.replace(/\/+$/, '');
  /** Runs that ended, as Plivo told them: a finished run does not change, so it is read once. */
  const finished = new Recent<PhoneAgentCall>();
  /** Which agent a run belongs to, learnt from a request Cardea took; `fetchCall` gets only the run id. */
  const runAgents = new Recent<string>();
  /** What `verify` read, for the `read` that follows on the same request. */
  const seen = new WeakMap<PhoneAgentRequest, PhoneAgentEvent>();

  function account(): string {
    const id = authId?.reveal();
    if (id === undefined || authToken === undefined) throw new PlivoAgentError('no Auth ID and Auth Token are saved');
    if (!/^[A-Za-z0-9]{1,40}$/.test(id)) throw new PlivoAgentError('the saved Auth ID is not one Plivo gives out');
    return id;
  }

  async function call(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    signal: AbortSignal,
    body?: unknown,
  ): Promise<unknown> {
    const id = account();
    const late = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
    let response: Response;
    try {
      response = await (fetchImpl ?? fetch)(`${root}/v1/Account/${id}/${path}`, {
        method,
        headers: {
          accept: 'application/json',
          authorization: `Basic ${Buffer.from(`${id}:${authToken?.reveal() ?? ''}`).toString('base64')}`,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        // The key goes to this host and no other.
        redirect: 'error',
        signal: late,
      });
    } catch {
      throw new PlivoAgentError(late.aborted ? 'Plivo did not answer in time' : 'Plivo could not be reached');
    }
    const text = await response.text().catch(() => '');
    let json: unknown;
    if (text !== '' && text.length <= MAX_BODY) {
      try {
        json = JSON.parse(text) as unknown;
      } catch {
        json = undefined;
      }
    }
    if (!response.ok) {
      // What Plivo wrote is kept on the error for this file to read, never put in its message.
      throw new PlivoAgentError(`Plivo refused the request (HTTP ${response.status})`, response.status, json);
    }
    if (text !== '' && json === undefined) throw new PlivoAgentError('Plivo answered with something that is not JSON');
    return json;
  }

  const status = (error: unknown) => (error instanceof PlivoAgentError ? error.status : undefined);

  /** Every page of a Plivo list, up to a cap. */
  async function list(path: string, signal: AbortSignal): Promise<Json[]> {
    const items: Json[] = [];
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const answer = await call('GET', `${path}?limit=20&offset=${page * 20}`, signal);
      const objects = isRecord(answer) && Array.isArray(answer.objects) ? answer.objects : [];
      for (const o of objects) if (isRecord(o)) items.push(o);
      const next = isRecord(answer) && isRecord(answer.meta) ? answer.meta.next : undefined;
      if (objects.length < 20 || next === null || next === undefined || items.length >= 500) break;
    }
    return items;
  }

  const digits = (value: string): string => {
    if (!/^\+[1-9][0-9]{6,14}$/.test(value)) throw new PlivoAgentError('the number is not in E.164');
    return value.slice(1);
  };

  const agentPath = (agentId: string): string => {
    const id = idOf(agentId);
    if (id === undefined) throw new PlivoAgentError('the agent id is not one Plivo gives out');
    return `AgentFlow/${id}/`;
  };

  async function agentNumbers(agentId: string, signal: AbortSignal): Promise<string[]> {
    const answer = await call('GET', `${agentPath(agentId)}Number/`, signal);
    const objects = isRecord(answer) && Array.isArray(answer.objects) ? answer.objects : [];
    return objects.flatMap((o) => (isRecord(o) && typeof o.number === 'string' ? [o.number.replace(/^\+/, '')] : []));
  }

  /** The id of the Plivo application that answers calls for this agent: its name carries the agent's id. */
  async function agentApplication(agentId: string, signal: AbortSignal): Promise<string | undefined> {
    for (const app of await list('Application/', signal)) {
      if (typeof app.app_name === 'string' && app.app_name.includes(agentId)) {
        const id = idOf(typeof app.app_id === 'number' ? String(app.app_id) : app.app_id);
        if (id !== undefined) return id;
      }
    }
    return undefined;
  }

  /** The application a number answers with now, from the application address on the number. */
  async function numberApplication(number: string, signal: AbortSignal): Promise<string | undefined> {
    const answer = await call('GET', `Number/${number}/`, signal);
    const uri = isRecord(answer) ? answer.application : undefined;
    const m = typeof uri === 'string' ? /\/Application\/([A-Za-z0-9_-]{1,64})\/?$/.exec(uri) : null;
    return m?.[1];
  }

  async function setApplication(number: string, appId: string, signal: AbortSignal): Promise<void> {
    await call('POST', `Number/${number}/`, signal, { app_id: appId });
  }

  async function detachNumber(value: string, signal: AbortSignal): Promise<void> {
    const number = digits(value);
    const appId = await numberApplication(number, signal);
    if (appId === undefined) return;
    const app = await call('GET', `Application/${appId}/`, signal);
    const name = isRecord(app) && typeof app.app_name === 'string' ? app.app_name : '';
    // Only an agent's application is taken off; a number set up for anything else is left as it is.
    if (!name.startsWith('PLIVO_CX')) return;
    await setApplication(number, '', signal);
  }

  async function publishFlow(agentId: string, ids: FlowIds, signal: AbortSignal): Promise<void> {
    try {
      await call('POST', `${agentPath(agentId)}Publish`, signal);
    } catch (error) {
      if (!(error instanceof PlivoAgentError) || error.status !== 422) throw error;
      const problem = publishProblem(error.answer, ids);
      if (/already\s+active/i.test(problem)) return;
      throw new PlivoAgentError(
        `Plivo would not publish the agent${problem === '' ? '' : `: ${problem}`}. Open ${PLIVO_BUILDER_URL}/${agentId} to see it.`,
        422,
      );
    }
  }

  /** Reads one run at Plivo, or the finished run already read. `undefined` when Plivo has none. */
  async function runOf(agentId: string, runId: string, nowMs: number, signal: AbortSignal) {
    const key = `${agentId}/${runId}`;
    const kept = finished.get(key);
    if (kept !== undefined) return { call: kept, terminal: true };
    let answer: unknown;
    try {
      answer = await call('GET', `${agentPath(agentId)}Run/${runId}/`, signal);
    } catch (error) {
      if (status(error) === 404) return undefined;
      throw error;
    }
    const run = readPlivoRun(answer, agentId, runId, nowMs);
    if (run?.terminal === true) finished.set(key, run.call);
    return run;
  }

  return {
    async check(signal) {
      try {
        await call('GET', 'AgentFlow/?limit=1', signal);
        return { ok: true };
      } catch (error) {
        const code = status(error);
        const reason =
          code === 401
            ? 'Plivo did not accept the Auth ID and Auth Token'
            : code === 403
              ? "Plivo's Agents API works only for a main account in Plivo's US region with AI agents turned on, not a subaccount or an India-region account"
              : error instanceof PlivoAgentError
                ? error.message
                : 'Plivo could not be reached';
        return { ok: false, reason };
      }
    },

    async voices() {
      return [PLIVO_VOICE];
    },

    async numbers(signal) {
      const numbers: PhoneAgentNumber[] = [];
      for (const entry of await list('Number/', signal)) {
        const value = phoneOf(entry.number);
        if (value !== undefined) numbers.push({ number: value });
      }
      return numbers;
    },

    async publish(spec, existing, signal) {
      const key = actionsKey?.reveal();
      if (key === undefined) throw new PlivoAgentError("this receptionist's key for its agent's requests is missing");
      const ids = flowIds(existing?.parts);
      const update = (agentId: string) =>
        call('POST', agentPath(agentId), signal, {
          description: 'Cardea receptionist',
          ...plivoFlow(spec, ids, agentId, key),
          allow_node_deletion: true,
        });
      if (existing !== undefined) {
        await update(existing.agentId);
        await publishFlow(existing.agentId, ids, signal);
        return { agentId: existing.agentId, parts: idParts(ids) };
      }
      const created = await call('POST', 'AgentFlow/', signal, {
        name: `Cardea receptionist ${ids.ai.slice(0, 8)}`,
        description: 'Cardea receptionist',
        ...plivoFlow(spec, ids, '', key),
      });
      const agentId = idOf(isRecord(created) ? created.agent_uuid : undefined);
      if (agentId === undefined) throw new PlivoAgentError('Plivo did not return the new agent id');
      try {
        // The requests the agent makes name it, and its id is known only now.
        await update(agentId);
        await publishFlow(agentId, ids, signal);
      } catch (error) {
        await call('DELETE', agentPath(agentId), signal).catch(() => {});
        throw error;
      }
      return { agentId, parts: idParts(ids) };
    },

    async attach(agent, value, signal) {
      const number = digits(value);
      if ((await agentNumbers(agent.agentId, signal)).includes(number)) return;
      const appId = await agentApplication(agent.agentId, signal);
      const before = appId === undefined ? undefined : await numberApplication(number, signal);
      if (appId !== undefined) await setApplication(number, appId, signal);
      if ((await agentNumbers(agent.agentId, signal)).includes(number)) return;
      if (appId !== undefined && before !== appId) await setApplication(number, before ?? '', signal).catch(() => {});
      throw new PlivoAgentError(
        `Plivo did not let Cardea put the agent on ${value}. Open ${PLIVO_BUILDER_URL}/${agent.agentId}, the Phone Numbers tab, and pick ${value} there; then publish again.`,
      );
    },

    async detach(value, signal) {
      await detachNumber(value, signal);
    },

    async remove(agent: PublishedAgent, value, signal): Promise<RemovalReport> {
      const left: string[] = [];
      let detached = value === undefined;
      if (value !== undefined) {
        try {
          await detachNumber(value, signal);
          detached = true;
        } catch {
          left.push(`the number ${value} still answers with agent ${agent.agentId}`);
        }
      }
      let deleted = false;
      try {
        await call('DELETE', agentPath(agent.agentId), signal);
        deleted = true;
      } catch (error) {
        if (status(error) === 404) deleted = true;
        else left.push(`the agent ${agent.agentId}`);
      }
      finished.clear();
      runAgents.clear();
      return { detached, deleted, left };
    },

    async verify(request) {
      try {
        const key = actionsKey?.reveal();
        const header = request.headers[ACTIONS_HEADER];
        if (key === undefined || typeof header !== 'string' || !sameKey(header, `Bearer ${key}`)) return false;
        const body = parse(request.rawBody);
        if (body === undefined) return false;
        const agentId = idOf(body.agent_id);
        const runId = idOf(body.run_uuid);
        if (agentId === undefined || runId === undefined) return false;
        const run = await runOf(agentId, runId, request.nowMs, AbortSignal.timeout(timeoutMs));
        if (run === undefined) return false;
        // A finished run is taken only for a short while after it ended: later, the request is old or replayed.
        if (run.terminal && request.nowMs - (run.call.endedAt ?? 0) > PLIVO_RUN_MAX_AGE_MS) return false;
        let event: PhoneAgentEvent;
        if (body.cardea === 'ended') {
          event = { kind: 'ended', call: run.call };
        } else if (body.cardea === 'ask') {
          const question = questionOf(body.question);
          if (question === undefined) return false;
          const from = phoneOf(body.from) ?? run.call.from;
          const args = isRecord(body.args) ? body.args : {};
          event = { kind: 'question', callId: runId, agentId, question, args, ...(from === undefined ? {} : { from }) };
        } else {
          return false;
        }
        runAgents.set(runId, agentId);
        seen.set(request, event);
        return true;
      } catch {
        return false;
      }
    },

    read(request) {
      return seen.get(request);
    },

    answer(text) {
      return { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8' }, body: text };
    },

    async fetchCall(callId, signal) {
      const runId = idOf(callId);
      if (runId === undefined) return undefined;
      const agentId = runAgents.get(runId);
      if (agentId === undefined) return undefined;
      const run = await runOf(agentId, runId, Date.now(), signal);
      return run?.terminal === true ? run.call : undefined;
    },
  };
}
