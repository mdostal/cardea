// The two public routes of `channel.a2a` (channels plan 4.6): the card, which anyone may read, and the
// endpoint, which needs a peer's token on every request.
//
// Trust rules. Everything in a request is data. Who is asking is the peer the token belongs to and
// nothing the request says. A request without a valid token gets one fixed answer whatever is wrong with
// it, and after ten of those in a minute the route answers such requests with 429; a request with a
// valid token is never counted. Three methods exist: send a message, get a task, cancel a task. The
// SDK's JSON-RPC handlers speak the protocol (1.0, and 0.3 for a client that names no version); this
// file decides who may ask, what may be asked, and writes one audit row per request.
import {
  A2A_VERSION_HEADER,
  type CancelTaskRequest,
  type GetTaskRequest,
  Role,
  type SendMessageRequest,
  type Task,
  TaskState,
} from '@a2a-js/sdk';
import { LegacyJsonRpcTransportHandler } from '@a2a-js/sdk/compat/v0_3/server';
import { A2AError, RequestMalformedError, TaskNotCancelableError, TaskNotFoundError } from '@a2a-js/sdk/errors';
import { type A2ARequestHandler, JsonRpcTransportHandler, ServerCallContext } from '@a2a-js/sdk/server';
import { TEXT_LINES } from '../../../channels/text/lines.js';
import type { TextTimers } from '../../../channels/text/runner.js';
import type { AgentPeers, AgentRequestMethod, AgentRequestResult } from '../../../contracts/agent-peers.js';
import type { InboundSink } from '../../../contracts/index.js';
import type { PublicHttpHandler, PublicRequest, PublicResponse } from '../../../contracts/public-routes.js';
import { publicRoutePath } from '../../../public/route-grammar.js';
import { cardV1, cardV03 } from './card.js';
import type { A2aSettings } from './settings.js';
import { type PeerTask, type PeerTasks, threadIdOf } from './tasks.js';

/** The largest request body the endpoint reads. */
export const MAX_BODY_BYTES = 64 * 1024;
/** How long a request waits for the answer before it is told that the task is still working. */
export const ANSWER_WAIT_MS = 30_000;
/** Requests without a valid token one route answers in a minute before it says 429. */
export const FAILURES_PER_MINUTE = 10;

export const A2A_ROUTE_CARD = 'agent-card';
export const A2A_ROUTE_ENDPOINT = 'a2a';

const JSON_TYPE = 'application/json; charset=utf-8';
const UNAUTHORIZED_BODY = '{"error":"unauthorized"}';
/** The public listener's own two refusals, word for word, so this route looks like any other. */
export const NOT_FOUND_BODY = '{"error":"not_found"}';
export const RATE_LIMITED_BODY = '{"error":"rate_limited"}';
const MINUTE_MS = 60_000;

/** What each method name of the two protocol versions asks for. Any other name is no method. */
const METHODS: Readonly<Record<'1.0' | '0.3', Readonly<Record<string, AgentRequestMethod>>>> = {
  '1.0': {
    SendMessage: 'send',
    GetTask: 'get',
    CancelTask: 'cancel',
    SendStreamingMessage: 'stream',
    SubscribeToTask: 'stream',
    CreateTaskPushNotificationConfig: 'push',
    GetTaskPushNotificationConfig: 'push',
    ListTaskPushNotificationConfigs: 'push',
    DeleteTaskPushNotificationConfig: 'push',
  },
  '0.3': {
    'message/send': 'send',
    'tasks/get': 'get',
    'tasks/cancel': 'cancel',
    'message/stream': 'stream',
    'tasks/resubscribe': 'stream',
    'tasks/pushNotificationConfig/set': 'push',
    'tasks/pushNotificationConfig/get': 'push',
    'tasks/pushNotificationConfig/list': 'push',
    'tasks/pushNotificationConfig/delete': 'push',
  },
};

/** JSON-RPC and A2A error codes this file answers with itself. */
const CODES = {
  parse: -32700,
  invalidRequest: -32600,
  noMethod: -32601,
  noPush: -32003,
  unsupported: -32004,
  version: -32009,
} as const;

const RESULT_OF_CODE: Readonly<Record<number, AgentRequestResult>> = {
  [-32001]: 'task_not_found',
  [-32002]: 'not_cancelable',
  [-32600]: 'invalid',
  [-32602]: 'invalid',
};

const STATES: Readonly<Record<PeerTask['phase'], TaskState>> = {
  working: TaskState.TASK_STATE_WORKING,
  completed: TaskState.TASK_STATE_COMPLETED,
  rejected: TaskState.TASK_STATE_REJECTED,
  canceled: TaskState.TASK_STATE_CANCELED,
};

const textPart = (text: string) => ({
  content: { $case: 'text' as const, value: text },
  metadata: undefined,
  filename: '',
  mediaType: '',
});

/** A task as the protocol shows it: the answer is its one artifact; a refusal is the message of its status. */
function toTask(task: PeerTask): Task {
  const answered = task.phase === 'completed' && task.lines.length > 0;
  const refused = task.phase === 'rejected' && task.lines.length > 0;
  return {
    id: task.id,
    contextId: task.contextId,
    status: {
      state: STATES[task.phase],
      timestamp: new Date(task.at).toISOString(),
      message: refused
        ? {
            messageId: `${task.id}-refusal`,
            contextId: task.contextId,
            taskId: task.id,
            role: Role.ROLE_AGENT,
            parts: task.lines.map(textPart),
            metadata: undefined,
            extensions: [],
            referenceTaskIds: [],
          }
        : undefined,
    },
    artifacts: answered
      ? [
          {
            artifactId: 'reply',
            name: 'reply',
            description: '',
            parts: task.lines.map(textPart),
            metadata: undefined,
            extensions: [],
          },
        ]
      : [],
    history: [],
    metadata: undefined,
  };
}

const headerOf = (request: PublicRequest, name: string): string | undefined => {
  const value = request.headers[name.toLowerCase()];
  return typeof value === 'string' ? value.trim() : undefined;
};

/** The protocol version a client speaks; one that names none speaks 0.3, as the protocol says. */
function versionOf(request: PublicRequest): '1.0' | '0.3' | undefined {
  const asked = headerOf(request, A2A_VERSION_HEADER) ?? '';
  if (asked === '' || /^0\.3(\.\d{1,3})?$/.test(asked)) return '0.3';
  return /^1\.0(\.\d{1,3})?$/.test(asked) ? '1.0' : undefined;
}

const json = (status: number, body: string, headers: Record<string, string> = {}): PublicResponse => ({
  status,
  headers: { 'content-type': JSON_TYPE, 'cache-control': 'no-store', ...headers },
  body,
});

export interface EndpointDeps {
  settings: A2aSettings;
  tasks: PeerTasks;
  peers: AgentPeers;
  publicAddress(): Promise<string | undefined>;
  /** Where messages go; undefined while the channel takes none. */
  sink(): InboundSink | undefined;
  now(): number;
  timers: TextTimers;
  onError(error: unknown): void;
}

export function createEndpoint(deps: EndpointDeps): Record<string, PublicHttpHandler> {
  const { tasks, peers, timers } = deps;
  /** Requests without a valid token, by route, in the minute that began at `start`. */
  const failures = new Map<string, { start: number; count: number }>();

  const record = (entry: Parameters<AgentPeers['record']>[0]) => peers.record(entry).catch(deps.onError);

  /** Waits for a task to leave `working`, up to the answer time. */
  async function wait(task: PeerTask): Promise<void> {
    let timer: unknown;
    const enough = new Promise<void>((resolve) => {
      timer = timers.setTimeout(resolve, ANSWER_WAIT_MS);
    });
    await Promise.race([task.settled, enough]);
    timers.clearTimeout(timer);
  }

  async function send(peerId: string, params: SendMessageRequest): Promise<Task> {
    const { message } = params;
    if (message === undefined || message.role !== Role.ROLE_USER || message.parts.length === 0) {
      throw new RequestMalformedError('A message needs the role user and at least one part.');
    }
    if (message.messageId.length > 256) throw new RequestMalformedError('The message id is too long.');
    if (message.taskId !== '') {
      // A task here is one message and its answer, so there is none to add to: the context goes on.
      if (tasks.find(peerId, message.taskId) === undefined) throw new TaskNotFoundError();
      throw new RequestMalformedError('A task takes one message; send the next one with the context id only.');
    }
    const text = message.parts.flatMap((p) => (p.content?.$case === 'text' ? [p.content.value] : [])).join('\n');
    const others = message.parts.filter((p) => p.content?.$case !== 'text').length;
    if (text.trim() === '' && others === 0) throw new RequestMalformedError('The message holds no text.');

    const { task, known } = tasks.open(peerId, message);
    if (!known) {
      const thread = { id: threadIdOf(peerId, task.contextId) };
      const sink = deps.sink();
      if (text.trim() === '') tasks.finish(thread.id, task.id, TEXT_LINES.files);
      else if (sink === undefined) tasks.finish(thread.id, task.id, TEXT_LINES.unavailable);
      else {
        // Not waited for: the runner takes messages one after another, and the answer comes by the task.
        sink({
          type: 'message',
          thread,
          author: { id: peerId },
          text,
          messageRef: task.id,
          direct: true,
          attachments: others,
        }).catch((error: unknown) => {
          deps.onError(error);
          tasks.finish(thread.id, task.id, TEXT_LINES.unavailable);
        });
      }
    }
    if (params.configuration?.returnImmediately !== true) await wait(task);
    return toTask(task);
  }

  function cancel(peerId: string, { id }: CancelTaskRequest): Task {
    const task = tasks.find(peerId, id);
    if (task === undefined) throw new TaskNotFoundError();
    if (task.phase !== 'working') throw new TaskNotCancelableError();
    tasks.cancel(task);
    const thread = { id: threadIdOf(peerId, task.contextId) };
    deps
      .sink()?.({ type: 'left', thread, author: { id: peerId } })
      .catch(deps.onError);
    return toTask(task);
  }

  function get(peerId: string, { id }: GetTaskRequest): Task {
    const task = tasks.find(peerId, id);
    if (task === undefined) throw new TaskNotFoundError();
    return toTask(task);
  }

  /** The protocol's handler for one peer. Only the three methods are ever called: `METHODS` is checked first. */
  function handlerFor(peerId: string, seen: (result: AgentRequestResult) => void): A2ARequestHandler {
    const guarded = async (run: () => Task | Promise<Task>): Promise<Task> => {
      try {
        const task = await run();
        const phase = tasks.find(peerId, task.id)?.phase;
        if (phase !== undefined) seen(phase);
        return task;
      } catch (error) {
        if (error instanceof A2AError) throw error;
        // What went wrong inside is the operator's to see, never the peer's.
        deps.onError(error);
        throw new Error('The request could not be handled.');
      }
    };
    const none = (): never => {
      throw new Error('not served');
    };
    return {
      sendMessage: (params) => guarded(() => send(peerId, params)),
      getTask: (params) => guarded(() => get(peerId, params)),
      cancelTask: (params) => guarded(() => cancel(peerId, params)),
      getAgentCard: none,
      getAuthenticatedExtendedAgentCard: none,
      sendMessageStream: none,
      createTaskPushNotificationConfig: none,
      getTaskPushNotificationConfig: none,
      listTaskPushNotificationConfigs: none,
      deleteTaskPushNotificationConfig: none,
      resubscribe: none,
      listTasks: none,
    };
  }

  /** The answer to a request with no valid token: the same 401 each time, then 429 until the minute is over. */
  async function refuse(request: PublicRequest): Promise<PublicResponse> {
    const now = deps.now();
    const held = failures.get(request.routeId);
    const window = held !== undefined && now - held.start < MINUTE_MS ? held : { start: now, count: 0 };
    window.count += 1;
    failures.set(request.routeId, window);
    if (window.count === 1) await record({ method: 'none', result: 'unauthorized' });
    if (window.count > FAILURES_PER_MINUTE) return json(429, RATE_LIMITED_BODY);
    return json(401, UNAUTHORIZED_BODY, { 'www-authenticate': 'Bearer' });
  }

  async function peerOf(request: PublicRequest): Promise<string | undefined> {
    const token = /^Bearer +([A-Za-z0-9_-]{1,256})$/i.exec(headerOf(request, 'authorization') ?? '')?.[1];
    return token === undefined ? undefined : peers.identify(token);
  }

  async function endpoint(request: PublicRequest): Promise<PublicResponse> {
    const peerId = await peerOf(request);
    if (peerId === undefined) return refuse(request);

    const body = request.rawBody ?? Buffer.alloc(0);
    let method: AgentRequestMethod = 'none';
    const failed = async (id: unknown, code: number, message: string, result: AgentRequestResult, status = 200) => {
      await record({ peerId, method, result });
      const known = typeof id === 'string' || typeof id === 'number' ? id : null;
      return json(status, JSON.stringify({ jsonrpc: '2.0', id: known, error: { code, message } }));
    };
    if (body.length > MAX_BODY_BYTES) {
      return failed(null, CODES.invalidRequest, 'The request is too large.', 'invalid', 413);
    }
    let rpc: unknown;
    try {
      rpc = JSON.parse(body.toString('utf8'));
    } catch {
      return failed(null, CODES.parse, 'The body is not JSON.', 'invalid');
    }
    if (typeof rpc !== 'object' || rpc === null || Array.isArray(rpc)) {
      return failed(null, CODES.invalidRequest, 'The body is not one JSON-RPC request.', 'invalid');
    }
    const { id, method: name } = rpc as { id?: unknown; method?: unknown };
    const version = versionOf(request);
    if (version === undefined) {
      return failed(id, CODES.version, 'This endpoint speaks A2A 1.0 and 0.3.', 'unsupported');
    }
    if (typeof name !== 'string') {
      return failed(id, CODES.invalidRequest, 'The request names no method.', 'invalid');
    }
    method = Object.hasOwn(METHODS[version], name) ? (METHODS[version][name] as AgentRequestMethod) : 'other';
    if (method === 'other') return failed(id, CODES.noMethod, 'Method not found.', 'method_not_found');
    if (method === 'stream') return failed(id, CODES.unsupported, 'Streaming is not supported.', 'unsupported');
    if (method === 'push') return failed(id, CODES.noPush, 'Push notifications are not supported.', 'unsupported');

    let result: AgentRequestResult | undefined;
    const handler = handlerFor(peerId, (seen) => {
      result = seen;
    });
    const transport =
      version === '1.0' ? new JsonRpcTransportHandler(handler) : new LegacyJsonRpcTransportHandler(handler);
    // Only streaming methods answer with a generator, and those were refused above.
    const answer = (await transport.handle(
      rpc as Record<string, unknown>,
      new ServerCallContext({ requestedVersion: version }),
    )) as { error?: { code: number } };
    if (answer.error !== undefined) result = RESULT_OF_CODE[answer.error.code] ?? 'failed';
    await record({ peerId, method, result: result ?? 'failed' });
    return json(200, JSON.stringify(answer));
  }

  async function card(request: PublicRequest): Promise<PublicResponse> {
    const address = await deps.publicAddress();
    // Without an address there is nothing true to say about where the endpoint is.
    if (address === undefined || address === '') return json(404, NOT_FOUND_BODY);
    const url = `${address.replace(/\/+$/, '')}${publicRoutePath('http', request.routeId, A2A_ROUTE_ENDPOINT)}`;
    const body = versionOf(request) === '1.0' ? cardV1(deps.settings, url) : cardV03(deps.settings, url);
    return json(200, JSON.stringify(body), { vary: A2A_VERSION_HEADER });
  }

  return { [A2A_ROUTE_CARD]: card, [A2A_ROUTE_ENDPOINT]: endpoint };
}
