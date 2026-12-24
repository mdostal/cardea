// What a signed-in person does in this browser and no operation can (D110): decide a waiting change, give the
// install's model its key, and link the install's Flayr account (s20-flayr-link). The routes take the browser
// session only, so an API token, the setup chat or MCP cannot use them. A key goes out once, in the body of one
// request, and no answer ever holds it; a linked Flayr key never reaches the browser at all.
import { OperationError } from './client';
import type { Untrusted } from './operations';
import type { Session } from './session';

export const APPROVAL_ROUTE = '/api/v1/ui/approval';
export const MODEL_ROUTE = '/api/v1/ui/model';
export const FLAYR_ROUTE = '/api/v1/ui/flayr';

/** A waiting change, in Cardea's words, before it is decided. */
export interface WaitingChange {
  summary: string;
  details: string[];
  /** Decided at a terminal only, whoever asks. */
  terminal_only: boolean;
}

export interface ModelProvider {
  adapter: string;
  title: string;
  recommended: boolean;
  fields: { name: string; label: string; usual?: string }[];
  keys: { name: string; label: string; required: boolean }[];
}

export interface ModelGiven {
  adapter: string;
  settings: Record<string, string>;
  keys: Record<string, string>;
}

/** A started Flayr link: the code to type on Flayr's link page, and that page. */
export interface FlayrLinkStarted {
  id: string;
  user_code: string;
  verification_uri: string;
  verification_uri_complete: string;
  expires_at: string;
}

export type FlayrLinkState = 'waiting' | 'linked' | 'expired' | 'denied' | 'failed';

export interface PersonClient {
  look(id: string): Promise<WaitingChange>;
  /** Applies it; what the operation answered. */
  approve(id: string): Promise<{ data: unknown; untrusted: Untrusted }>;
  refuse(id: string): Promise<void>;
  providers(): Promise<ModelProvider[]>;
  /** Stores the model and its key, then asks the model one short thing; why it did not answer, if it did not. */
  giveModel(given: ModelGiven): Promise<{ answers: boolean; problem?: string }>;
  /** Asks Flayr for a link code; Cardea polls Flayr and stores the key itself. */
  startFlayrLink(): Promise<FlayrLinkStarted>;
  flayrLinkState(id: string): Promise<FlayrLinkState>;
}

export interface PersonClientOptions {
  session: Session;
  fetch?: typeof fetch;
  onNetworkError?: () => void;
}

export function createPersonClient(options: PersonClientOptions): PersonClient {
  const doFetch = options.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args));

  async function post<T>(route: string, body: unknown): Promise<T> {
    const token = options.session.token();
    let response: Response;
    try {
      response = await doFetch(route, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token ?? ''}`,
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify(body),
        credentials: 'omit',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
      });
    } catch {
      options.onNetworkError?.();
      throw new OperationError('network', 'Cardea could not be reached. Try again.', 0);
    }
    if (response.status === 401) options.session.clear();
    const answer = (await response.json().catch(() => undefined)) as
      | (T & { error?: { code?: string; message?: string } })
      | undefined;
    if (!response.ok || answer === undefined) {
      throw new OperationError(
        answer?.error?.code ?? 'bad_response',
        answer?.error?.message || 'That did not work. Try again.',
        response.status,
      );
    }
    return answer;
  }

  return {
    look: (id) => post<WaitingChange>(APPROVAL_ROUTE, { id, decision: 'show' }),
    approve: (id) => post<{ data: unknown; untrusted: Untrusted }>(APPROVAL_ROUTE, { id, decision: 'approve' }),
    refuse: async (id) => {
      await post(APPROVAL_ROUTE, { id, decision: 'refuse' });
    },
    providers: async () => (await post<{ providers: ModelProvider[] }>(MODEL_ROUTE, {})).providers,
    giveModel: (given) => post(MODEL_ROUTE, given),
    startFlayrLink: () => post<FlayrLinkStarted>(FLAYR_ROUTE, {}),
    flayrLinkState: async (id) => (await post<{ state: FlayrLinkState }>(FLAYR_ROUTE, { id })).state,
  };
}
