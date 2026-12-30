// A fake operations client for component tests: answers from handlers keyed by operation name and
// records every call. No network, no fetch.
import type { CallOptions, CallResult, OperationsClient } from '../../src/api/client';
import { OperationError } from '../../src/api/client';
import type { OperationInput, OperationName, OperationOutput } from '../../src/api/operations';
import { conversations } from './conversations';
import { insights } from './insights';

export type Handler<N extends OperationName> = (
  input: OperationInput<N>,
  options: CallOptions,
) => CallResult<OperationOutput<N>> | OperationOutput<N> | Promise<CallResult<OperationOutput<N>> | OperationOutput<N>>;

export type Handlers = { [N in OperationName]?: Handler<N> };

export interface RecordedCall {
  name: OperationName;
  input: unknown;
}

function isResult(value: unknown): value is CallResult<unknown> {
  return typeof value === 'object' && value !== null && 'kind' in value && 'untrusted' in value;
}

export interface FakeOptions {
  /** Answers `client.characterModel`; without it no character has a 3D model. */
  characterModel?: (ref: string, answering?: boolean) => ArrayBuffer | Promise<ArrayBuffer>;
  /** Answers `client.recording`; without it every call has no recording. */
  recording?: (slug: string, id: string) => Blob | Promise<Blob>;
  /** Answers `client.liveCamera`; without it no conversation has a camera copy. */
  liveCamera?: (sessionId: string) => string | null | Promise<string | null>;
  /** Answers `client.liveRoom`; without it no conversation has a meeting picture. */
  liveRoom?: (sessionId: string) => Blob | null | Promise<Blob | null>;
  /** Answers `client.liveVoice`; without it no conversation has a voice to hear. */
  liveVoice?: (
    sessionId: string,
    signal: AbortSignal,
  ) =>
    | { type: string; body: ReadableStream<Uint8Array> }
    | null
    | Promise<{
        type: string;
        body: ReadableStream<Uint8Array>;
      } | null>;
}

export function createFakeClient(
  handlers: Handlers = {},
  fake: FakeOptions = {},
): { client: OperationsClient; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const client: OperationsClient = {
    async characterModel(ref, _signal, answering) {
      if (!fake.characterModel) throw new OperationError('no_model', 'no model in the fake', 404);
      return fake.characterModel(ref, answering);
    },
    async recording(slug, id) {
      if (!fake.recording) throw new OperationError('no_audio', 'no recording in the fake', 404);
      return fake.recording(slug, id);
    },
    async liveCamera(sessionId) {
      return fake.liveCamera ? fake.liveCamera(sessionId) : null;
    },
    async liveRoom(sessionId) {
      return fake.liveRoom ? fake.liveRoom(sessionId) : null;
    },
    async liveVoice(sessionId, signal) {
      return fake.liveVoice ? fake.liveVoice(sessionId, signal) : null;
    },
    async characterImage(of, image, signal) {
      const whose = typeof of === 'string' ? { slug: of } : of;
      const result = await client.call('character.gallery', { ...whose, image }, { signal });
      if (result.kind !== 'done' || !result.data.preview) throw new Error('missing preview');
      return result.data.preview;
    },
    async call(name, input, options = {}) {
      calls.push({ name, input });
      const handler = handlers[name] as Handler<typeof name> | undefined;
      if (!handler) throw new OperationError('invalid_input', `no fake for ${name}`, 400);
      const answer = await handler(input, options);
      return isResult(answer) ? answer : { kind: 'done', data: answer, untrusted: {} };
    },
  } as OperationsClient;
  return { client, calls };
}

/** The receptionists the fake answers `receptionist.list` with by default. */
export const SAMPLE_RECEPTIONISTS = [
  { slug: 'front-desk', level: 'screening' },
  { slug: 'studio', level: 'responding' },
];

export function defaultHandlers(): Handlers {
  return {
    'receptionist.list': () => ({ receptionists: SAMPLE_RECEPTIONISTS }),
    'calls.list': () => ({ calls: [] }),
    'conversations.list': conversations([]),
    'conversations.search': () => ({ lines: [], found: 0, conversations: 0, waiting: 0, next: null, not_read: [] }),
    'numbers.list': () => ({ numbers: [] }),
    'update.pending': () => ({ pending: false }),
  };
}
