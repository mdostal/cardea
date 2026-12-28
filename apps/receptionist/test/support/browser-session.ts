// A browser signed in to a running service (PANT-2312): `cardea ui pair` prints a code at a (pretend)
// terminal, the code is traded at the real operator listener, and every call carries what a page of the
// operator UI sends: the session's bearer, the listener's own origin and JSON.
import { cardeaWith } from '../cli/helpers.js';
import type { ApiAnswer, LivePhone } from './live-phone.js';

/** Runs `cardea ui pair` at a pretend terminal and returns the printed code. */
export async function pairingCode(home: string, ...args: string[]): Promise<string> {
  const run = await cardeaWith({ isTerminal: true }, { CARDEA_HOME: home }, 'ui', 'pair', ...args);
  const code = /\b([A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4})\b/.exec(run.out)?.[1];
  if (code === undefined) throw new Error(`ui pair printed no code: ${run.err}`);
  return code;
}

export interface SignedInBrowser {
  id: string;
  token: string;
  headers: Record<string, string>;
  /** One operation, as the page sends it. `headers` replaces or (with undefined) drops single ones. */
  call(name: string, input?: object, headers?: Record<string, string | undefined>): Promise<ApiAnswer>;
  /** The same, sending back the confirmation the first answer asks for. */
  confirmed(name: string, input?: object): Promise<ApiAnswer>;
  /** Opens the event stream; the caller cancels the body. */
  stream(slug: string, headers?: Record<string, string | undefined>): Promise<Response>;
}

/** Signs a browser in with a fresh pairing code; `args` go to `cardea ui pair`. */
export async function signInBrowser(
  phone: Pick<LivePhone, 'operatorUrl'> & { h: { home: string } },
  ...args: string[]
): Promise<SignedInBrowser> {
  const origin = new URL(phone.operatorUrl).origin;
  const json = { origin, 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' };
  const signedIn = await fetch(`${origin}/api/v1/ui/session`, {
    method: 'POST',
    headers: json,
    body: JSON.stringify({ code: await pairingCode(phone.h.home, ...args), device: 'Test phone' }),
  });
  if (signedIn.status !== 200) throw new Error(`sign-in answered ${signedIn.status}`);
  const { token, id } = (await signedIn.json()) as { token: string; id: string };
  const headers = { ...json, authorization: `Bearer ${token}` };
  const merged = (extra: Record<string, string | undefined> = {}) =>
    Object.fromEntries(
      Object.entries({ ...headers, ...extra }).filter((e): e is [string, string] => e[1] !== undefined),
    );

  const call: SignedInBrowser['call'] = async (name, input = {}, extra) => {
    const response = await fetch(`${origin}/api/v1/operations/${name}`, {
      method: 'POST',
      headers: merged(extra),
      body: JSON.stringify(input),
    });
    return { status: response.status, body: await response.json() };
  };
  return {
    id,
    token,
    headers,
    call,
    async confirmed(name, input = {}) {
      const asked = await call(name, input);
      return asked.status === 409 ? call(name, { ...input, confirm: asked.body.error.confirm }) : asked;
    },
    stream: (slug, extra) =>
      fetch(`${origin}/api/v1/events/stream?slug=${slug}`, {
        headers: merged({ 'content-type': undefined, ...extra }),
      }),
  };
}
