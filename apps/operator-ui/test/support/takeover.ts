// The live controls over the real operations client and a fake operator listener that answers as the
// server does: it checks every input with the operation's own schema, asks for the exact confirmation
// the operation describes, and runs nothing until it comes back. Events are pushed separately, so a
// test can see that the panel shows nothing before one arrives.
import { callsLiveListOperation } from '../../../receptionist/src/operations/ops/call-events.ts';
import {
  callsLiveEndOperation,
  callsLiveForwardOperation,
  callsLiveReleaseOperation,
  callsLiveSayOperation,
  callsLiveTakeOperation,
} from '../../../receptionist/src/operations/ops/calls-live.ts';
import {
  callsRecordingStartOperation,
  callsRecordingStopOperation,
} from '../../../receptionist/src/operations/ops/calls-recording.ts';
import { TAKEOVER_REFUSALS } from '../../../receptionist/src/takeover/types.ts';
import { createOperationsClient } from '../../src/api/client';
import type { StreamEvent } from '../../src/api/events';
import { type BrowserSession, createBrowserSession, STORAGE_KEY } from '../../src/api/session';
import type { Clock } from '../../src/live/LiveHeader';
import { LIVE_SLUG, push, renderPanel } from './live';
import { type FakeServices, fakeServices } from './render';

export const LIVE_OPERATIONS = {
  callsLiveListOperation,
  callsLiveSayOperation,
  callsLiveTakeOperation,
  callsLiveReleaseOperation,
  callsLiveForwardOperation,
  callsLiveEndOperation,
  callsRecordingStopOperation,
  callsRecordingStartOperation,
};
const byName = new Map(Object.values(LIVE_OPERATIONS).map((op) => [op.name as string, op]));

export const CALL = 'call-0001';
/** This browser's session id, and another one's. */
export const ME = 'ui_00000000000000aa';
export const OTHER = 'ui_00000000000000bb';
export const ALL_CONTROLS = ['say', 'take', 'release', 'forward_now', 'end', 'stop_recording'];

export interface Ran {
  name: string;
  input: Record<string, unknown>;
}

export interface TakeoverServer {
  fetch: typeof fetch;
  /** Every live operation that was asked for, confirmed or not. */
  sent: Ran[];
  /** The ones that ran: a confirmed one carries its `confirm`. */
  ran: Ran[];
  /** The next call of `name` is refused with this code. */
  refuse(name: string, code: string, message?: string): void;
  forwardTarget: { id: string; label: string } | null;
  /** Every phone, when there is more than the first. */
  forwardTargets?: { id: string; label: string }[];
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export function takeoverServer(): TakeoverServer {
  const refusals = new Map<string, string>();
  const server: TakeoverServer = {
    sent: [],
    ran: [],
    forwardTarget: { id: 'front', label: 'Front desk' },
    refuse: (name, code, message = TAKEOVER_REFUSALS[code as keyof typeof TAKEOVER_REFUSALS] ?? 'Refused.') =>
      refusals.set(name, `${code}: ${message}`),
    fetch: (async (url: string, init: RequestInit) => {
      const name = decodeURIComponent(String(url).split('/').at(-1) ?? '');
      const input = JSON.parse(String(init.body)) as Record<string, unknown>;
      if (name === 'calls.list') return json(200, { data: { calls: [] }, untrusted: {} });
      const op = byName.get(name);
      if (op === undefined)
        return json(404, { error: { code: 'unsupported_surface', message: 'unsupported surface' } });
      const { confirm, ...rest } = input;
      const parsed = op.input.safeParse(rest);
      if (!parsed.success) return json(400, { error: { code: 'invalid_input', message: 'invalid input' } });
      if (name === 'calls.live.list') {
        const row = {
          session_id: CALL,
          controls: ALL_CONTROLS,
          forward_target: server.forwardTarget,
          forward_targets: server.forwardTargets ?? (server.forwardTarget ? [server.forwardTarget] : []),
        };
        return json(200, { data: { sessions: [row] }, untrusted: {} });
      }
      server.sent.push({ name, input });
      const expected = (op.confirm?.describe as ((value: unknown) => string) | undefined)?.(parsed.data);
      if (expected !== undefined && confirm !== expected) {
        return json(409, {
          error: { code: 'confirm_required', message: 'Confirmation required', confirm: expected },
        });
      }
      const refusal = refusals.get(name);
      if (refusal !== undefined) {
        refusals.delete(name);
        return json(400, { error: { code: 'invalid_input', message: refusal } });
      }
      server.ran.push({ name, input });
      return json(200, { data: { session_id: CALL }, untrusted: {} });
    }) as typeof fetch,
  };
  return server;
}

/** A signed-in browser whose session id is `id`. */
export function browserSession(id = ME): BrowserSession {
  const record = JSON.stringify({ token: 'test-token', id, expires_at: '2099-01-01T00:00:00.000Z' });
  const store = (value: string | null) => ({
    getItem: (key: string) => (key === STORAGE_KEY ? value : null),
    setItem: () => {},
    removeItem: () => {},
  });
  return createBrowserSession({ session: store(record), local: store(null) });
}

let seq = 0;
const event = (type: string, data: Record<string, unknown>, untrusted: StreamEvent['untrusted'] = {}): StreamEvent => ({
  seq: ++seq,
  type,
  data,
  untrusted,
  at: new Date(Date.UTC(2026, 11, 13, 10, 0, seq)).toISOString(),
  sessionId: CALL,
});

export const started = (controls: readonly string[] = ALL_CONTROLS, mode = 'screen', recording = 'audio') =>
  event('session.started', { mode, controls, recording, channel: { id: 'phone', kind: 'live' } });
export const recordingState = (from: string, to: string, reason: string) =>
  event('recording.state', { from, to, reason });
export const takeover = (
  action: 'take' | 'release' | 'say' | 'forward_now' | 'end',
  mode: 'model' | 'operator',
  by: string = ME,
) => event('takeover.state', { mode, action, operatorSessionId: by });
/** The warning before the call-length limit (PANT-3304), with `at` so a test knows when it was sent. */
export const timeLeft = (msLeft: number) => event('takeover.time_left', { msLeft });
export const spoken = (text: string, by: 'operator' | 'model' = 'operator') =>
  event(
    'reply.spoken',
    { turn: 1, by },
    { text: { text, source: by === 'operator' ? 'operator' : 'assistant', truncated: false } },
  );
export const forwardResult = (reached: 'yes' | 'no') =>
  event('forward.result', { targetId: 'front', mode: 'cold', reached, failed: false });
export const ended = () => event('session.ended', { outcome: 'ended', why: 'operator_ended' });

/** The live panel with a call in progress, over the fake listener. */
export function renderLiveCall(
  options: { server?: TakeoverServer; events?: readonly StreamEvent[]; session?: BrowserSession; now?: Clock } = {},
) {
  const server = options.server ?? takeoverServer();
  const session = options.session ?? browserSession();
  const services: FakeServices = fakeServices({
    session,
    client: createOperationsClient({ session, fetch: server.fetch }),
  });
  const result = renderPanel({ services, now: options.now });
  push(services, options.events ?? [started()]);
  return { ...result, server, services, slug: LIVE_SLUG, ref: { slug: LIVE_SLUG, session_id: CALL } };
}
