// The one flow `phone_agent.plivo` publishes (PANT-3647): Start → one `ai_agent_v2` conversation → an `http_request`
// that tells Cardea the call is over → an end node. The whole graph is sent on every create and update, with ids
// Cardea made (UUID v4) and keeps in the published agent's parts, sent back unchanged each time.
//
// Read on 2026-12-27 (plivo-agent-docs.mintlify.app api/agents and api/node-types, the plivo-cx-agents skill):
// node {id, name, type, left, top, config: {model}}; connection {source: "<node id>.<handle>", target:
// "<node id>.Input"}; start takes triggers ["call"] and has the handle `call`; ai_agent_v2 takes channel,
// instructions, initial_wait_time, intents [{id, intent_name, intent_instructions}], actions, extract_variables and
// instruction_attachments, and has one handle per intent name plus `error`; http_request has `success` and
// `failed`; end_conversation takes end_message. Lists are sent as [] and strings as "", never null. Plivo drops a
// first response, so the opening line goes into the instructions.
//
// Not public, so best effort and confirmed by the live check `phone-agent-plivo` (docs/live-checks.yaml): the fields
// of an HTTP action and of the http_request node (readable only with a key, at GET /AgentFlowNode/<type>/), and the
// names of the variables that carry the run id, the caller's number and the action's arguments. They are all here,
// in this one file, so the live check changes one place.
import { randomUUID } from 'node:crypto';
import type { PhoneAgentQuestion, PhoneAgentSpec } from '../../../contracts/phone-agent.js';

/** The run id: one run is one call. Unverified name (see above). */
export const RUN_VARIABLE = '{{run_uuid}}';
/** The caller's number, by analogy with the documented `{{Start.call.to}}`. */
export const FROM_VARIABLE = '{{Start.call.from}}';
/** The arguments the model filled in for an action, as a JSON object. Unverified name (see above). */
export const ARGS_VARIABLE = '{{parameters}}';
/** What every request Cardea's agent sends carries, so Cardea knows it for its own. */
export const ACTIONS_HEADER = 'authorization';

export const FINISHED_INTENT = 'Call Finished';
export const NODE_NAMES = Object.freeze({
  start: 'Start',
  ai: 'Receptionist',
  ended: 'Tell Cardea',
  end: 'End',
});
const QUESTIONS: readonly PhoneAgentQuestion[] = ['free_times', 'ask_for_time', 'take_message'];

/** The ids Cardea made for one agent's flow. Kept in `PublishedAgent.parts` under these keys. */
export interface FlowIds {
  readonly start: string;
  readonly ai: string;
  readonly ended: string;
  readonly end: string;
  readonly finished: string;
  readonly free_times: string;
  readonly ask_for_time: string;
  readonly take_message: string;
}
const ID_KEYS: readonly (keyof FlowIds)[] = [
  'start',
  'ai',
  'ended',
  'end',
  'finished',
  'free_times',
  'ask_for_time',
  'take_message',
];
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** The ids kept from an earlier publish, with a new UUID v4 for any that is missing or not one. */
export function flowIds(parts: Readonly<Record<string, string>> | undefined): FlowIds {
  const ids: Record<string, string> = {};
  for (const key of ID_KEYS) {
    const kept = parts?.[key];
    ids[key] = kept !== undefined && UUID_V4.test(kept) ? kept : randomUUID();
  }
  return ids as unknown as FlowIds;
}

/** The ids as parts of the published agent. */
export function idParts(ids: FlowIds): Record<string, string> {
  const parts: Record<string, string> = {};
  for (const key of ID_KEYS) parts[key] = ids[key];
  return parts;
}

type Json = Record<string, unknown>;

/** The body an action posts to Cardea's `ask` route, before Plivo puts the variables in. */
export function askTemplate(question: PhoneAgentQuestion, agentId: string): string {
  return `{"cardea":"ask","question":"${question}","agent_id":"${agentId}","run_uuid":"${RUN_VARIABLE}","from":"${FROM_VARIABLE}","args":${ARGS_VARIABLE}}`;
}

/** The body the http_request node posts to Cardea's `ended` route. */
export function endedTemplate(agentId: string): string {
  return `{"cardea":"ended","agent_id":"${agentId}","run_uuid":"${RUN_VARIABLE}"}`;
}

/** The instructions as Plivo stores them: the opening line first, since Plivo has no field for it. */
export function plivoInstructions(spec: PhoneAgentSpec): string {
  return [
    `Open every call by saying exactly this, before anything else: "${spec.openingLine}"`,
    '',
    spec.instructions,
    '',
    `Keep the call under ${Math.round(spec.maxCallSeconds / 60)} minutes. When it is over, say goodbye and finish.`,
  ].join('\n');
}

/**
 * The full graph for one agent. `agentId` is empty on the very first create, when Plivo has not given the agent its
 * id yet; the update that follows at once fills it in.
 */
export function plivoFlow(spec: PhoneAgentSpec, ids: FlowIds, agentId: string, actionsKey: string): Json {
  const headers = [
    { key: 'Authorization', value: `Bearer ${actionsKey}` },
    { key: 'Content-Type', value: 'application/json' },
  ];
  const actions = QUESTIONS.flatMap((question) => {
    const tool = spec.tools.find((t) => t.name === question);
    if (tool === undefined) return [];
    return [
      {
        id: ids[question],
        action_type: 'HTTP',
        name: tool.name,
        description: tool.description,
        method: 'POST',
        url: spec.askUrl,
        headers,
        body: askTemplate(question, agentId),
        parameters: tool.parameters,
        timeout: 8,
      },
    ];
  });
  const nodes = [
    {
      id: ids.start,
      name: NODE_NAMES.start,
      type: 'start',
      left: 400,
      top: 50,
      config: { model: { triggers: ['call'] } },
    },
    {
      id: ids.ai,
      name: NODE_NAMES.ai,
      type: 'ai_agent_v2',
      left: 400,
      top: 300,
      config: {
        model: {
          channel: 'call',
          initial_wait_time: 3,
          instructions: plivoInstructions(spec),
          intents: [
            {
              id: ids.finished,
              intent_name: FINISHED_INTENT,
              intent_instructions:
                'The caller has said goodbye, has what they came for, or the call cannot usefully go on.',
            },
          ],
          actions,
          extract_variables: [],
          instruction_attachments: [],
        },
      },
    },
    {
      id: ids.ended,
      name: NODE_NAMES.ended,
      type: 'http_request',
      left: 400,
      top: 550,
      config: {
        model: { method: 'POST', url: spec.endedUrl, headers, body: endedTemplate(agentId), timeout: 8 },
      },
    },
    {
      id: ids.end,
      name: NODE_NAMES.end,
      type: 'end_conversation',
      left: 400,
      top: 800,
      config: { model: { end_message: 'Thank you for calling. Goodbye.' } },
    },
  ];
  const wire = (from: string, handle: string, to: string) => ({ source: `${from}.${handle}`, target: `${to}.Input` });
  // Every handle the AI node has is wired: its one intent and `error`. Both tell Cardea, then end.
  const connections = [
    wire(ids.start, 'call', ids.ai),
    wire(ids.ai, FINISHED_INTENT, ids.ended),
    wire(ids.ai, 'error', ids.ended),
    wire(ids.ended, 'success', ids.end),
    wire(ids.ended, 'failed', ids.end),
  ];
  return { nodes, connections };
}

/** Our own name for a node id, for a plain-words publish error; `undefined` for an id that is not ours. */
export function nodeNameOf(ids: FlowIds, id: string): string | undefined {
  if (id === ids.start) return NODE_NAMES.start;
  if (id === ids.ai) return NODE_NAMES.ai;
  if (id === ids.ended) return NODE_NAMES.ended;
  if (id === ids.end) return NODE_NAMES.end;
  return undefined;
}
