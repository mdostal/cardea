// Human Review's channel routes over HTTP (`guide/channels.md`, proposal). Human Review listens on the
// loopback address only; the channel token (`hrc_…`) comes from the operator's secrets, never settings.
// A refusal keeps only its code. Human Review's `message` is not passed on, because it can echo app text.
import {
  type AnswerBody,
  type Challenge,
  type ChallengeBody,
  type HumanReviewChannel,
  type Outcome,
  REFUSALS,
  type Recorded,
  type Refusal,
  type WaitingList,
} from './contract.js';

export const HUMAN_REVIEW_DEFAULT_URL = 'http://127.0.0.1:7806';

export interface HumanReviewClientOptions {
  readonly token: string;
  readonly baseUrl?: string;
  readonly fetch?: typeof fetch;
}

export function createHumanReviewChannel(options: HumanReviewClientOptions): HumanReviewChannel {
  const base = (options.baseUrl ?? HUMAN_REVIEW_DEFAULT_URL).replace(/\/+$/, '');
  const doFetch = options.fetch ?? fetch;

  async function call<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<Outcome<T>> {
    let response: Response;
    try {
      response = await doFetch(`${base}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${options.token}`,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch {
      return { ok: false, refusal: 'unreachable' };
    }
    const parsed: unknown = await response.json().catch(() => undefined);
    if (!response.ok) return { ok: false, refusal: refusalOf(parsed) };
    if (parsed === undefined || parsed === null || typeof parsed !== 'object') return { ok: false, refusal: 'other' };
    return { ok: true, value: parsed as T };
  }

  const id = (requestId: string) => `/v1/channel/requests/${encodeURIComponent(requestId)}`;
  return {
    waiting: (waitSeconds = 25) =>
      call<WaitingList>('GET', `/v1/channel/requests?wait=${Math.max(0, Math.floor(waitSeconds))}`),
    state: (requestId) => call<{ state: string }>('GET', id(requestId)),
    challenge: (requestId, body: ChallengeBody) => call<Challenge>('POST', `${id(requestId)}/challenge`, body),
    answer: (requestId, body: AnswerBody) => call<Recorded>('POST', `${id(requestId)}/answer`, body),
    stop: () => call<{ stopped: true }>('POST', '/v1/channel/stop', {}),
  };
}

function refusalOf(body: unknown): Refusal {
  const code = (body as { error?: { code?: unknown } } | undefined)?.error?.code;
  return typeof code === 'string' && (REFUSALS as readonly string[]).includes(code) ? (code as Refusal) : 'other';
}
