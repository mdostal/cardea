// The operations client: every call is `POST /api/v1/operations/<name>` with the input as the JSON
// body and the bearer in the `Authorization` header (never in the address, never in a cookie).
// The answer is the F6b envelope `{ data, untrusted }`; outside text stays in `untrusted` and is
// shown only through `UntrustedText`.
//
// Fixed handling, the same for every screen:
// - `unauthorized` (401): the session is cleared and `onUnauthorized` runs (the shell goes to sign-in).
// - `confirm_required`: the confirmation text is shown to the operator by `confirm`; when they accept,
//   the call is sent again once with `confirm` set to that exact text.
// - `forbidden` (403) and any other error: an `OperationError` with the code.
// - HTTP 202: the operation is approval-required (D41); nothing changed and the result is a pending
//   approval to finish at a terminal with `cardea approve <id>`.
import type { OperationInput, OperationName, OperationOutput, Untrusted } from './operations';
import type { Session } from './session';

export interface PendingApproval {
  id: string;
  summary: string;
  expires_at: string;
}

export type CallResult<O> =
  | { kind: 'done'; data: O; untrusted: Untrusted }
  | { kind: 'pending_approval'; approval: PendingApproval; untrusted: Untrusted };

export type ErrorCode =
  | 'unauthorized'
  | 'forbidden'
  | 'confirm_required'
  | 'invalid_input'
  | 'rate_limited'
  | 'unsupported_surface'
  | 'internal_error'
  | 'confirm_declined'
  | 'network'
  | 'bad_response';

export class OperationError extends Error {
  constructor(
    readonly code: ErrorCode | (string & {}),
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'OperationError';
  }
}

/** Shows the exact confirmation text to the operator; resolves true when they accept it. */
export type Confirm = (text: string) => Promise<boolean>;

export interface CallOptions {
  confirm?: Confirm;
  signal?: AbortSignal;
}

export interface OperationsClient {
  characterImage(slug: string, image: string, signal: AbortSignal): Promise<string>;
  /** A phone call's recording from the operator listener's playback route; needs `read_sensitive`. */
  recording(slug: string, id: string, signal: AbortSignal): Promise<Blob>;
  /**
   * The latest copy of a meeting's camera from the operator listener's live route, as a data URL; null
   * when the conversation has no picture now. Needs `read_sensitive`. Kept in memory only, never cached.
   */
  liveCamera(sessionId: string, signal: AbortSignal): Promise<string | null>;
  /** The character's voice in a live conversation, as it speaks (s20-voice-listen); streamed, never stored. */
  liveVoice(sessionId: string, signal: AbortSignal): Promise<ReadableStream<Uint8Array<ArrayBuffer>>>;
  call<N extends OperationName>(
    name: N,
    input: OperationInput<N>,
    options?: CallOptions,
  ): Promise<CallResult<OperationOutput<N>>>;
}

export interface ClientOptions {
  session: Session;
  /** Base address of the operator listener; empty means the page's own origin. */
  base?: string;
  fetch?: typeof fetch;
  onUnauthorized?: () => void;
  /** Runs when a call got no answer at all (the network failed), so the app can check the install. */
  onNetworkError?: () => void;
  /** Used when a call passes no `confirm` of its own; without either, `confirm_required` is an error. */
  confirm?: Confirm;
}

interface ErrorBody {
  error?: { code?: unknown; message?: unknown; confirm?: unknown };
}

const MESSAGES: Record<string, string> = {
  unauthorized: 'Signed out. Sign in again with a pairing code from the terminal.',
  forbidden: 'This session is not allowed to do that.',
  confirm_declined: 'Not confirmed; nothing changed.',
  network: 'The operator listener did not answer.',
  bad_response: 'The operator listener sent an answer the UI does not understand.',
  no_audio: 'This call has no recording: only its transcript was kept.',
  carrier_not_configured: 'The carrier is not set up, so the recording cannot be fetched.',
  carrier_refused: 'The carrier refused to send the recording.',
  carrier_unavailable: 'The carrier did not send the recording.',
};

const message = (code: string, fallback: string) => MESSAGES[code] ?? fallback;

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function untrustedOf(body: Record<string, unknown>): Untrusted {
  return isObject(body.untrusted) ? (body.untrusted as Untrusted) : {};
}

export function createOperationsClient(options: ClientOptions): OperationsClient {
  const doFetch = options.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const base = options.base ?? '';

  function signOut(status: number): never {
    options.session.clear();
    options.onUnauthorized?.();
    throw new OperationError('unauthorized', message('unauthorized', ''), status);
  }

  async function send(name: string, input: unknown, signal: AbortSignal | undefined, accept = 'application/json') {
    const token = options.session.token();
    if (!token) signOut(0);
    try {
      return await doFetch(`${base}/api/v1/operations/${encodeURIComponent(name)}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          accept,
        },
        body: JSON.stringify(input),
        credentials: 'omit',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        signal,
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      options.onNetworkError?.();
      throw new OperationError('network', message('network', ''), 0);
    }
  }

  async function call(name: string, input: unknown, callOptions: CallOptions = {}, confirmed = false) {
    const response = await send(name, input, callOptions.signal);
    const body = await readJson(response);

    if (response.status === 401) signOut(401);

    if (response.ok) {
      if (!isObject(body)) throw new OperationError('bad_response', message('bad_response', ''), response.status);
      if (response.status === 202) {
        const data = isObject(body.data) ? body.data : {};
        const approval = data.pending_approval;
        if (!isObject(approval) || typeof approval.id !== 'string') {
          throw new OperationError('bad_response', message('bad_response', ''), 202);
        }
        return {
          kind: 'pending_approval',
          approval: approval as unknown as PendingApproval,
          untrusted: untrustedOf(body),
        };
      }
      return { kind: 'done', data: body.data, untrusted: untrustedOf(body) };
    }

    const error = isObject(body) ? (body as ErrorBody).error : undefined;
    const code = typeof error?.code === 'string' ? error.code : 'bad_response';
    const serverMessage = typeof error?.message === 'string' ? error.message : '';

    if (code === 'confirm_required' && !confirmed) {
      // The registry names the exact text in the error (B6b.7); `confirm` is preferred when present.
      const text = typeof error?.confirm === 'string' ? error.confirm : serverMessage;
      const ask = callOptions.confirm ?? options.confirm;
      if (!ask || !text) throw new OperationError('confirm_required', serverMessage, response.status);
      if (!(await ask(text))) throw new OperationError('confirm_declined', message('confirm_declined', ''), 0);
      const withConfirm = { ...(isObject(input) ? input : {}), confirm: text };
      return call(name, withConfirm, callOptions, true);
    }

    throw new OperationError(code, message(code, serverMessage || code), response.status);
  }

  async function characterImage(slug: string, image: string, signal: AbortSignal): Promise<string> {
    const response = await send('character.gallery', { slug, image }, signal, 'image/*');
    if (response.status === 401) signOut(401);
    const type = response.headers.get('content-type');
    if (!response.ok || !type || !/^image\/(png|jpeg|webp)$/.test(type))
      throw new OperationError('bad_response', message('bad_response', ''), response.status);
    // The UI's CSP allows data images. Never put credentials in an image URL.
    const blob = await response.blob();
    return new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  }
  async function recording(slug: string, id: string, signal: AbortSignal): Promise<Blob> {
    const token = options.session.token();
    if (!token) signOut(0);
    let response: Response;
    try {
      // The route is not an operation (control/exclusions.ts): the audio is binary, fetched with the
      // bearer in the header like every call, and played from a blob URL, never from an address with a token.
      response = await doFetch(`${base}/api/v1/calls/${encodeURIComponent(slug)}/${encodeURIComponent(id)}/recording`, {
        method: 'GET',
        headers: { authorization: `Bearer ${token}`, accept: 'audio/*' },
        credentials: 'omit',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        signal,
      });
    } catch (error) {
      if (signal.aborted) throw error;
      options.onNetworkError?.();
      throw new OperationError('network', message('network', ''), 0);
    }
    if (response.status === 401) signOut(401);
    if (!response.ok) {
      const body = await readJson(response);
      const code = isObject(body) && typeof body.error === 'string' ? body.error : 'bad_response';
      throw new OperationError(code, message(code, code), response.status);
    }
    if (!/^audio\//.test(response.headers.get('content-type') ?? '')) {
      throw new OperationError('bad_response', message('bad_response', ''), response.status);
    }
    return response.blob();
  }
  async function liveCamera(sessionId: string, signal: AbortSignal): Promise<string | null> {
    const token = options.session.token();
    if (!token) signOut(0);
    let response: Response;
    try {
      // Not an operation either (control/exclusions.ts `calls.live.camera`): the bearer goes in the header,
      // the picture comes back as bytes and is shown from a data URL, never from an address with a token.
      response = await doFetch(`${base}/api/live/${encodeURIComponent(sessionId)}/camera`, {
        method: 'GET',
        headers: { authorization: `Bearer ${token}`, accept: 'image/jpeg' },
        credentials: 'omit',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        signal,
      });
    } catch (error) {
      if (signal.aborted) throw error;
      options.onNetworkError?.();
      throw new OperationError('network', message('network', ''), 0);
    }
    if (response.status === 401) signOut(401);
    if (response.status === 404) return null;
    if (!response.ok) {
      const body = await readJson(response);
      const code = isObject(body) && typeof body.error === 'string' ? body.error : 'bad_response';
      throw new OperationError(code, message(code, code), response.status);
    }
    if (response.headers.get('content-type') !== 'image/jpeg') {
      throw new OperationError('bad_response', message('bad_response', ''), response.status);
    }
    const blob = await response.blob();
    return new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  }

  async function liveVoice(sessionId: string, signal: AbortSignal): Promise<ReadableStream<Uint8Array<ArrayBuffer>>> {
    const token = options.session.token();
    if (!token) signOut(0);
    let response: Response;
    try {
      // Not an operation either (control/exclusions.ts `calls.live.voice`): a live audio stream with the
      // bearer in the header, read chunk by chunk and dropped as it plays.
      response = await doFetch(`${base}/api/live/${encodeURIComponent(sessionId)}/voice`, {
        method: 'GET',
        headers: { authorization: `Bearer ${token}`, accept: 'audio/*' },
        credentials: 'omit',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        signal,
      });
    } catch (error) {
      if (signal.aborted) throw error;
      options.onNetworkError?.();
      throw new OperationError('network', message('network', ''), 0);
    }
    if (response.status === 401) signOut(401);
    if (!response.ok) throw new OperationError('not_found', 'No live voice for this call.', response.status);
    if (!/^audio\//.test(response.headers.get('content-type') ?? '') || !response.body) {
      throw new OperationError('bad_response', message('bad_response', ''), response.status);
    }
    return response.body;
  }
  return { characterImage, recording, liveCamera, liveVoice, call: call as OperationsClient['call'] };
}
