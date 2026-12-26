// The running service with a phone receptionist, for the tests of what an operator sees of and does to
// a live call (PANT-2311). Everything starts as `cardea init` and `cardea start` do it: the carrier,
// the tunnel and the model are the fakes of `fake-providers.ts`, the calls arrive over loopback, and
// the operator's side is the real operator API with the stored token.
import { readOperatorToken } from '../../src/home/token.js';
import { FakeCarrier, TEST_PUBLIC_URL } from './fake-carrier.js';
import { loopbackTransport, waitFor } from './fake-carrier-net.js';
import { type FakeInstall, type FakeInstallOptions, fakeInstall, SLUG } from './fake-providers.js';

/** A second receptionist of the same install, with no phone. */
export const OTHER_SLUG = 'second-desk';

export interface ApiAnswer {
  status: number;
  // biome-ignore lint/suspicious/noExplicitAny: each test reads the fields of the operation it called.
  body: any;
}

export interface LiveCallRow {
  session_id: string;
  channel: { id: string; kind: string };
  runtime_id: string | null;
  takeover_mode: string;
  recording_state: string;
  controls: string[];
}

export interface LiveEventRow {
  seq: number;
  type: string;
  data: Record<string, unknown>;
  stored: boolean;
  untrusted?: unknown;
}

export interface LivePhone {
  h: FakeInstall;
  carrier: FakeCarrier;
  operatorUrl: string;
  publicUrl: string;
  /** The operator token of the install. */
  bearer: string;
  /** `POST /api/v1/operations/<name>` on the running service, with the operator token (or `token`). */
  api(name: string, input: Record<string, unknown>, token?: string): Promise<ApiAnswer>;
  /** The same, sending the confirmation the first answer asks for. */
  confirmed(name: string, input: Record<string, unknown>): Promise<ApiAnswer>;
  live(slug?: string): Promise<LiveCallRow[]>;
  /** The events of one session as `calls.events` gives them, with the marked text beside them. */
  events(
    sessionId: string,
    slug?: string,
  ): Promise<{ status: number; source?: string; events: LiveEventRow[]; text: string }>;
  close(): Promise<void>;
}

export interface LivePhoneOptions extends FakeInstallOptions {
  answers?: Record<string, string | boolean | undefined>;
  /** Runs after `cardea init`, before the service starts, with what init printed (an approval to give at the terminal). */
  afterInit?(h: FakeInstall, printed: string): Promise<void>;
}

export async function livePhone(opts: LivePhoneOptions = {}): Promise<LivePhone> {
  // The browser runs sign in with a code, as another device does; on this computer none is asked for (PANT-3561).
  const h = fakeInstall({ ...opts, env: { CARDEA_UI_SIGN_IN: 'code', ...opts.env } });
  const transports: { close(): void }[] = [];
  const close = async () => {
    for (const transport of transports.splice(0)) transport.close();
    await h.close();
  };
  try {
    const must = async (argv: string[]) => {
      const run = await h.run(argv);
      if (run.err !== '') throw new Error(run.err);
      return run.out;
    };
    const initialised = await must(['init', '--answers', h.answersFile(opts.answers)]);
    await opts.afterInit?.(h, initialised);
    const second = ['--yes', '--brand', 'Second Desk', '--blurb', 'Second.', '--no-record-audio'];
    await must(['receptionist', 'add', OTHER_SLUG, ...second]);
    await must(['start']);
    const service = h.started[0];
    if (service?.publicUrl === undefined) throw new Error('the service has no public listener');
    const voiceUrl = String(h.twilio.calls('incoming.update').at(-1)?.data.VoiceUrl);
    const routeId = voiceUrl.slice(`${TEST_PUBLIC_URL}/hooks/`.length, -'/voice'.length);
    const transport = loopbackTransport(service.publicUrl);
    transports.push(transport);
    const carrier = new FakeCarrier({ transport, routeId });
    const bearer = readOperatorToken(h.home).reveal();

    const { api, confirmed } = operatorClient(service.operatorUrl, bearer);
    return {
      h,
      carrier,
      operatorUrl: service.operatorUrl,
      publicUrl: service.publicUrl,
      bearer,
      api,
      confirmed,
      async live(slug = SLUG) {
        return (await api('calls.live.list', { slug })).body.data.sessions as LiveCallRow[];
      },
      async events(sessionId, slug = SLUG) {
        const answer = await api('calls.events', { slug, session_id: sessionId, limit: 500 });
        // An empty list would read as "nothing happened".
        if (answer.status === 429) throw new Error('the test asked the operator API too often');
        const data = answer.body.data as { source: string; events: LiveEventRow[] } | undefined;
        return {
          status: answer.status,
          ...(data === undefined ? {} : { source: data.source }),
          events: data?.events ?? [],
          text: JSON.stringify(answer.body.untrusted ?? {}),
        };
      },
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}

/** The caller says each line and waits for the answer to it. */
export async function sayAll(
  relay: Awaited<ReturnType<Awaited<ReturnType<FakeCarrier['call']>>['connect']>>,
  lines: readonly string[],
) {
  for (const line of lines) {
    const before = relay.texts().length;
    relay.say(line);
    await waitFor(() => relay.texts().length > before);
  }
}

/**
 * Waits until an asynchronous check holds. Most checks ask the operator API, which allows a limited number of
 * requests a minute: after the first quick looks it asks less often, so a long wait does not use them up.
 */
export async function until(check: () => Promise<boolean>, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (let looks = 0; !(await check()); looks += 1) {
    if (Date.now() > deadline) throw new Error('the condition did not become true in time');
    await new Promise((resolve) => setTimeout(resolve, looks < 20 ? 10 : 200));
  }
}

/**
 * How long one operator API call may take. A call answers in milliseconds, but on a saturated build host
 * (load 70) one took longer than 15 s (PANT-3212); this only catches a hang, under the test timeout.
 */
const API_CALL_MS = 60_000;

export function operatorClient(operatorUrl: string, bearer: string): Pick<LivePhone, 'api' | 'confirmed'> {
  const api = async (name: string, input: Record<string, unknown>, token = bearer): Promise<ApiAnswer> => {
    const signal = AbortSignal.timeout(API_CALL_MS);
    try {
      const response = await fetch(`${operatorUrl}/api/v1/operations/${name}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(input),
        signal,
      });
      return { status: response.status, body: await response.json() };
    } catch (error) {
      // fetch rejects with the bare abort reason, which has no stack: name the call that waited.
      if (signal.aborted) throw new Error(`${name} did not answer within ${API_CALL_MS} ms`, { cause: error });
      throw error;
    }
  };
  return {
    api,
    async confirmed(name, input) {
      const asked = await api(name, input);
      const text = String(asked.body.error?.message ?? '').replace(/^Confirmation required: /, '');
      if (asked.body.error?.code !== 'confirm_required') return asked;
      return api(name, { ...input, confirm: text });
    },
  };
}
