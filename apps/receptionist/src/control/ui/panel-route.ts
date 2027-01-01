// Cardea in Google Meet's side panel (PANT-4315, D197): the page Google Meet shows in its frame, the panel's own few
// routes, and the signed-in person's yes to the code it shows. Trust rules:
// - PANEL_PAGE is the only page of Cardea another site may frame, and only https://meet.google.com. The guard lets a
//   cross-site load of it through for that alone (`FRAMED_ROUTE`); every other page keeps `frame-ancestors 'none'`.
//   The page holds nothing but built files and the number of the operator's Google project.
// - Framed, the page also loads one script from Google, the add-on kit, which tells it the meeting's code. So the page's
//   rules let it ask the panel's own routes and no other route of Cardea, open no window and load nothing else.
// - The routes take no bearer token of Cardea. Each asks for a panel pass (panel/passes.ts) itself, from a page of this
//   listener (same origin, a Host it answers to). A pass is a wrong token on every other route.
// - Google's script runs in the page and could use the pass there: read, send the receptionist in, stop, ask. That is why
//   an answer never holds private sources (panel/meeting.ts) and why the pass opens nothing else.
// - The yes is a signed-in browser's and nobody else's: the operator API with a token and MCP have no form of it, as
//   for "Add a device". The person types the code, for one receptionist the session reaches.
// - All of it is on the operator listener. The public listener has no part of it.
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { HomePath } from '../../home/resolve.js';
import { listUiSessions } from '../../home/token.js';
import { bearerToken } from '../../http/auth.js';
import type { OpenRoute } from '../../http/operator.js';
import { ForbiddenOperationError, OperationError, RefusedOperationError } from '../../operations/registry.js';
import type { OperationRegistry, OperationServices } from '../../operations/types.js';
import { MEETING_CODE, panelMeeting, panelViewSchema } from '../../panel/meeting.js';
import { createPass, MEET_KIT, PANEL_PAGE, type PanelPass, passOf, projectNumberOf } from '../../panel/passes.js';
import { QUESTION_MAX_CHARS } from '../../screen/ask.js';
import type { Slug } from '../../store/slug.js';
import { openSystemStore } from '../../store/system-store.js';
import { apiError } from '../api/errors.js';
import { recordOperationAudit } from '../audit.js';
import { FRAMED_ROUTE, isSameOrigin, type OriginPolicy, TokenBucketLimiter, validatedHost } from '../guards.js';
import { buildUntrustedEnvelope } from '../untrusted.js';
import { createAttemptLimiter } from './pairing.js';
import { ASK_MS, ASKS_PER_MINUTE, createPanelAsks } from './panel-asks.js';
import { signedInPerson } from './person-route.js';
import { DEFAULT_UI_DIST, UI_PREFIX } from './static.js';
import { cameThroughDoor } from './this-computer.js';

export { PANEL_PAGE };

const API = '/api/v1/panel/';
export const PANEL_ROUTES = ['code', 'pass', 'meeting', 'notes', 'stop', 'ask'].map((name) => `${API}${name}`);
export const PANEL_APPROVE_ROUTE = '/api/v1/ui/panel';

export const PANEL_OPEN_ROUTES: readonly OpenRoute[] = [
  { url: PANEL_PAGE, reason: "the page of Google Meet's side panel: built static files only, nothing of a meeting" },
  ...PANEL_ROUTES.map((url) => ({
    url,
    reason:
      "a route of Google Meet's side panel: no sign-in reaches another site's frame, so it asks for a panel pass itself, or for the secret of a code that a signed-in person must approve; same origin, JSON and rate limited",
  })),
];

export const FRAME_HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
} as const;

const csp = (host: string): string =>
  [
    "default-src 'none'",
    `script-src 'self' ${MEET_KIT}`,
    "style-src 'self'",
    "img-src 'self'",
    // `http:` also stands for `https:` on the same host.
    `connect-src http://${host}${API}`,
    'frame-ancestors https://meet.google.com',
    "base-uri 'none'",
    "form-action 'none'",
    'sandbox allow-scripts allow-same-origin allow-forms',
  ].join('; ');

const PER_MINUTE = 120;
const PANEL_ELSEWHERE = "Type the panel's code on this company's own page, not on the page for all companies.";
const NO_PASS = 'This panel has no pass, or it was withdrawn or ran out.';
const BROWSERS = ['Edg', 'OPR', 'Firefox', 'Chrome', 'Safari'] as const;
const BROWSER_NAMES = { Edg: 'Edge', OPR: 'Opera', Firefox: 'Firefox', Chrome: 'Chrome', Safari: 'Safari' } as const;
const SYSTEMS = ['Android', 'iPhone', 'iPad', 'CrOS', 'Windows', 'Mac', 'Linux'] as const;

/** The browser in words of our own: what it says of itself is outside text, and is stored nowhere. */
function deviceOf(request: FastifyRequest): string {
  const agent = String(request.headers['user-agent'] ?? '');
  const browser = BROWSERS.find((name) => agent.includes(`${name}/`));
  const system = SYSTEMS.find((name) => agent.includes(name));
  const on = system === 'CrOS' ? 'ChromeOS' : system;
  return `${browser === undefined ? 'A browser' : BROWSER_NAMES[browser]}${on === undefined ? '' : ` on ${on}`}`;
}

const escaped = (text: string): string => text.replace(/[^\w:/.-]/g, (c) => `&#${c.codePointAt(0)};`);

async function pageOf(dist: string, projectNumber: string | undefined): Promise<string> {
  const html = await readFile(resolve(dist, 'panel.html'), 'utf8').catch(() => undefined);
  if (html === undefined) return '<!doctype html><title>Cardea</title><p>The side panel is not built.</p>\n';
  return html
    .replace(/(\b(?:href|src)=")\.\//g, `$1${UI_PREFIX}`)
    .replace('<html ', `<html data-kit="${escaped(MEET_KIT)}" data-project="${escaped(projectNumber ?? '')}" `);
}

const code = z.string().regex(MEETING_CODE);
const inMeeting = z.strictObject({ code });
const notesBody = z.strictObject({ code, confirm: z.string().max(1000).optional() });
const askBody = z.strictObject({ code, question: z.string().trim().min(1).max(QUESTION_MAX_CHARS) });
const passBody = z.strictObject({ secret: z.string().min(1).max(100) });
const approveBody = z.strictObject({ code: z.string().min(1).max(32), receptionist: z.string().min(1).max(64) });

export interface PanelRouteDeps {
  home: HomePath;
  policy: OriginPolicy;
  ops: OperationRegistry;
  services: OperationServices;
  dist?: string;
  clock?: () => number;
}

export function registerPanelRoutes(app: FastifyInstance, deps: PanelRouteDeps): void {
  const { home, policy } = deps;
  const now = () => new Date(deps.clock?.() ?? Date.now());
  const asks = createPanelAsks(() => now().getTime());
  const wrongCodes = createAttemptLimiter({ onLock: () => {}, clock: () => now().getTime() });
  const limiter = new TokenBucketLimiter(PER_MINUTE, 60_000, () => now().getTime());
  const codeLimiter = new TokenBucketLimiter(ASKS_PER_MINUTE, 60_000, () => now().getTime());

  app.get(PANEL_PAGE, { config: FRAMED_ROUTE }, async (request, reply) => {
    const host = validatedHost(request, policy);
    if (host === undefined) return apiError(reply, 'forbidden');
    return reply
      .headers({ ...FRAME_HEADERS, 'content-security-policy': csp(host) })
      .send(await pageOf(deps.dist ?? DEFAULT_UI_DIST, projectNumberOf(home)));
  });

  /** A route of the panel: from its own page, within the limit, with a body of exactly these fields. */
  function route<T>(
    name: string,
    body: z.ZodType<T>,
    limit: TokenBucketLimiter,
    run: (input: T, request: FastifyRequest, reply: FastifyReply) => Promise<unknown>,
    allowed: (request: FastifyRequest, reply: FastifyReply) => boolean = () => true,
  ): void {
    app.post(
      `${API}${name}`,
      {
        bodyLimit: 4096,
        onRequest: async (request, reply) => {
          reply.header('cache-control', 'no-store');
          if (!isSameOrigin(request, policy)) return apiError(reply, 'forbidden');
          if (!allowed(request, reply)) return reply;
          if (!limit.take(passes.get(request)?.id ?? request.ip).allowed) return apiError(reply, 'rate_limited');
        },
      },
      async (request, reply) => {
        const parsed = body.safeParse(request.body);
        if (!parsed.success) return apiError(reply, 'invalid_input');
        try {
          return await run(parsed.data, request, reply);
        } catch (error) {
          // Fixed text only; anything else is the listener's own error answer.
          if (error instanceof ForbiddenOperationError) return apiError(reply, 'forbidden');
          if (error instanceof RefusedOperationError) return apiError(reply, 'invalid_input', error.message);
          if (error instanceof OperationError) return apiError(reply, 'invalid_input', 'That is not possible now.');
          throw error;
        }
      },
    );
  }

  const passes = new WeakMap<FastifyRequest, PanelPass>();
  const holdsPass = (request: FastifyRequest, reply: FastifyReply): boolean => {
    const presented = bearerToken(request.headers.authorization);
    const pass = presented === undefined ? undefined : passOf(home, presented, now());
    if (pass === undefined) {
      apiError(reply, 'unauthorized', NO_PASS);
      return false;
    }
    passes.set(request, pass);
    return true;
  };
  function withPass<T extends { code: string }>(
    name: string,
    body: z.ZodType<T>,
    run: (meeting: ReturnType<typeof panelMeeting>, input: T, reply: FastifyReply) => Promise<unknown>,
  ): void {
    route(
      name,
      body,
      limiter,
      async (input, request, reply) => {
        const pass = passes.get(request);
        if (pass === undefined) return apiError(reply, 'unauthorized', NO_PASS);
        return run(panelMeeting(deps, pass, input.code), input, reply);
      },
      holdsPass,
    );
  }

  route('code', z.strictObject({}), codeLimiter, async (_input, request) => {
    const asked = asks.start(deviceOf(request));
    return { code: `${asked.code.slice(0, 4)}-${asked.code.slice(4)}`, secret: asked.secret, minutes: ASK_MS / 60_000 };
  });
  route('pass', passBody, limiter, async ({ secret }, _request, reply) => {
    const found = asks.collect(secret);
    if (found === 'waiting') return { state: 'waiting' };
    // Signed out between the yes and now: the yes went with it.
    const signedIn = found !== 'gone' && listUiSessions(home, now()).some(({ id }) => id === found.approvedBy);
    if (found === 'gone' || !signedIn) return apiError(reply, 'unauthorized', 'That code ran out or was used.');
    return { state: 'ready', pass: createPass(home, found, now()).pass };
  });
  withPass('meeting', inMeeting, async (meeting) => buildUntrustedEnvelope(panelViewSchema, await meeting.view()));
  withPass('notes', notesBody, async (meeting, { confirm }) => meeting.takeNotes(confirm));
  withPass('stop', inMeeting, async (meeting) => meeting.stop());
  withPass('ask', askBody, async (meeting, { question }, reply) => {
    const said = await meeting.ask(question);
    if (said === undefined) return apiError(reply, 'invalid_input', 'Cardea is not in this meeting.');
    const { state, answer } = said;
    return {
      data: { state },
      untrusted: answer === null ? {} : { answer: { text: answer, source: 'companion_note', truncated: false } },
    };
  });

  app.post(PANEL_APPROVE_ROUTE, { bodyLimit: 1024 }, async (request, reply) => {
    const caller = signedInPerson(request, reply, policy);
    if (caller === undefined) return reply;
    if (cameThroughDoor(request)) return apiError(reply, 'not_through_door', PANEL_ELSEWHERE);
    const parsed = approveBody.safeParse(request.body);
    if (!parsed.success) return apiError(reply, 'invalid_input');
    if (!caller.receptionists.includes(parsed.data.receptionist)) return apiError(reply, 'forbidden');
    if (wrongCodes.locked()) return apiError(reply, 'rate_limited', 'Too many wrong codes. Wait a minute.');
    const { code: typed, receptionist } = parsed.data;
    const approved = asks.approve(typed, { receptionist, approvedBy: caller.id });
    if (approved === undefined) {
      await wrongCodes.failed();
      return apiError(
        reply,
        'invalid_input',
        'That code did not work: it ran out, was used, or was typed wrong. The panel shows the one to type.',
      );
    }
    const system = await openSystemStore(home);
    const row = await system.getReceptionist(receptionist as Slug).finally(() => system.close());
    await recordOperationAudit({
      home,
      operation: 'meetings.panel.approve',
      via: 'api',
      tokenId: caller.id,
      ...(row === undefined ? {} : { receptionistId: row.id }),
      // The client that was let in: the pass by its id, as it stands in the list and in the rows of what it does.
      client: approved.id,
    });
    return { approved: true };
  });
}
