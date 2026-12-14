// What a channel that other agents use is told about them (c4-a2a-exposure, channels plan 4.6). An
// agent is a peer: an id, made by the operator, that a token belongs to. The adapter asks whose token
// a request carries and leaves one audit row per request; it never sees the list of peers, their
// labels or a token's hash.

/** What a request asked for, in closed words. `other` is a method there is none of; `none` a body that names none. */
export const AGENT_REQUEST_METHODS = ['send', 'get', 'cancel', 'stream', 'push', 'other', 'none'] as const;
export type AgentRequestMethod = (typeof AGENT_REQUEST_METHODS)[number];

/** How a request ended: the state of its task, or why there is none. */
export const AGENT_REQUEST_RESULTS = [
  'completed',
  'working',
  'rejected',
  'canceled',
  'task_not_found',
  'not_cancelable',
  'unsupported',
  'method_not_found',
  'invalid',
  'failed',
  'unauthorized',
] as const;
export type AgentRequestResult = (typeof AGENT_REQUEST_RESULTS)[number];

/** The id of a peer: made here, never taken from a request. */
export const AGENT_PEER_ID = /^peer_[0-9a-f]{16}$/;

export interface AgentPeers {
  /** The peer this token belongs to now, or undefined for any other string. */
  identify(token: string): Promise<string | undefined>;
  /** Writes one audit row: ids and the words above, never text. */
  record(entry: { peerId?: string; method: AgentRequestMethod; result: AgentRequestResult }): Promise<void>;
}
