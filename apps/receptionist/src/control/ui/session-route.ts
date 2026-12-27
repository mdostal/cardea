// `POST /api/v1/ui/session` (ui-auth-session, UI.29, UI.33): a browser trades a pairing code for a
// `ui` token. It is the one API route without a bearer token, so it carries its own guards, all of
// them before the body is read: the Host must be one the listener answers to, the request must come
// from a page of this listener (same origin), and the body must be JSON of at most 1 KB. Trust rules:
// a wrong, used and expired code get the same answer; five wrong codes in a minute lock pairing (and
// leave an audit row), and so does a burst of requests of any kind; the token is in the response body
// only, never in a header, a cookie or a log line.
//
// On the computer Cardea runs on no code is needed (PANT-3561, D133): the page asks with `this_computer` and
// this-computer.ts decides from the connection, never from what the page says.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { HomePath } from '../../home/resolve.js';
import { createUiSession, UI_DEVICE_LABEL } from '../../home/token.js';
import type { UiAuditKind } from '../../operations/types.js';
import { isSameOrigin, type OriginPolicy } from '../guards.js';
import { ATTEMPT_WINDOW_MS, type AttemptLimiter, createAttemptLimiter, redeemPairing } from './pairing.js';

export const SESSION_ROUTE = '/api/v1/ui/session';

/** Requests of any kind the route takes in one minute before it answers 429. */
export const MAX_REQUESTS_PER_WINDOW = 30;

const BODY_LIMIT = 1024;
const DEFAULT_DEVICE = 'Browser';

const DEFAULT_THIS_COMPUTER = 'This computer';

/** Without a code: the page runs on the computer Cardea runs on (PANT-3561). */
const hereBody = z.strictObject({ this_computer: z.literal(true), installed: z.boolean().optional() });

const sessionBody = z.strictObject({
  code: z.string().min(1).max(32),
  device: z.string().regex(UI_DEVICE_LABEL).optional(),
  remember: z.boolean().optional(),
  /** The page runs as the installed app (display only, shown in `ui.sessions.list`). */
  installed: z.boolean().optional(),
});

/** The fixed answers: none of them repeats what was sent or says why a code failed. */
const ANSWERS = {
  forbidden: [403, 'Sign in from the operator UI served by this listener.'],
  unsupported: [415, 'Send the code as JSON.'],
  bad_request: [400, 'Send a code.'],
  unauthorized: [
    401,
    'That code did not work: it was used, it ran out, or a newer one replaced it. On the computer Cardea runs on, open Devices and press Add a device for a new one.',
  ],
  rate_limited: [
    429,
    'Too many attempts. Wait a minute. Then, on the computer Cardea runs on, open Devices and press Add a device for a new code.',
  ],
} as const;

function answer(reply: FastifyReply, code: keyof typeof ANSWERS): FastifyReply {
  const [status, message] = ANSWERS[code];
  return reply.code(status).header('cache-control', 'no-store').send({ error: { code, message } });
}

function isJson(type: string | undefined): boolean {
  return typeof type === 'string' && type.split(';')[0]?.trim().toLowerCase() === 'application/json';
}

export interface SessionRouteDeps {
  home: HomePath;
  policy: OriginPolicy;
  /** Whether this request comes from the computer Cardea runs on; without it every browser needs a code. */
  thisComputer?(request: FastifyRequest): Promise<boolean>;
  /** Every receptionist's name, for a session made without a code. */
  receptionists?(): Promise<string[]>;
  /** Writes a `system_audit` row. */
  audit(kind: UiAuditKind): Promise<void>;
  /** Test seams. */
  limiter?: AttemptLimiter;
  clock?: () => number;
}

export function registerSessionRoute(app: FastifyInstance, deps: SessionRouteDeps): void {
  const clock = deps.clock ?? Date.now;
  const limiter = deps.limiter ?? createAttemptLimiter({ onLock: () => deps.audit('ui_pairing_locked'), clock });
  let recent: number[] = [];

  async function start(reply: FastifyReply, input: Parameters<typeof createUiSession>[1]): Promise<FastifyReply> {
    const { token, session } = createUiSession(deps.home, input, new Date(clock()));
    await deps.audit('ui_session_created');
    return reply.header('cache-control', 'no-store').send({
      token,
      id: session.id,
      expires_at: session.expiresAt,
      scopes: session.scopes,
      receptionists: session.receptionists,
    });
  }

  app.post(
    SESSION_ROUTE,
    {
      bodyLimit: BODY_LIMIT,
      onRequest: async (request, reply) => {
        if (!isSameOrigin(request, deps.policy)) return answer(reply, 'forbidden');
        if (!isJson(request.headers['content-type'])) return answer(reply, 'unsupported');
        const now = clock();
        recent = [...recent.filter((t) => now - t < ATTEMPT_WINDOW_MS), now];
        if (recent.length > MAX_REQUESTS_PER_WINDOW || limiter.locked()) return answer(reply, 'rate_limited');
      },
    },
    async (request, reply) => {
      const here = hereBody.safeParse(request.body);
      if (here.success) {
        if ((await deps.thisComputer?.(request)) !== true) {
          // Not an error: the page then shows its code screen.
          return reply.header('cache-control', 'no-store').send({ code_needed: true });
        }
        return await start(reply, {
          receptionists: (await deps.receptionists?.()) ?? [],
          device: DEFAULT_THIS_COMPUTER,
          remember: true,
          installed: here.data.installed === true,
        });
      }
      const parsed = sessionBody.safeParse(request.body);
      if (!parsed.success) return answer(reply, 'bad_request');
      const now = new Date(clock());
      const pending = redeemPairing(deps.home, parsed.data.code, now);
      if (pending === undefined) {
        await limiter.failed();
        return answer(reply, limiter.locked() ? 'rate_limited' : 'unauthorized');
      }
      return await start(reply, {
        receptionists: pending.receptionists,
        device: parsed.data.device ?? pending.name ?? DEFAULT_DEVICE,
        remember: parsed.data.remember === true,
        installed: parsed.data.installed === true,
      });
    },
  );
}
