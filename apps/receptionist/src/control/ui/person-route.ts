// What a person does in the signed-in browser and nobody else can ask for (D110, PANT-3397): decide a pending
// approval, and give the install's model its key. Neither is an operation, so the operator API with a token and
// MCP have no form of them. Trust rules:
// - only a browser session (`ui` token, made with a one-time code from the terminal) gets past the door, from a
//   page of this listener; an API token, the operator token and MCP are refused;
// - an approval is applied through the same port as `cardea approve`, with the session as the approver;
// - what `terminalOnly` names still waits for the terminal, whoever asks;
// - a key arrives in the request body, goes to the secret store, and is in no answer, log line or audit row.
import { randomBytes } from 'node:crypto';
import type { Registry } from '@cardea/conversation';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  type FlayrLinkClock,
  type FlayrLinkEnd,
  FlayrLinkError,
  pollFlayrLink,
  startFlayrLink,
} from '../../character/flayr-link.js';
import type { HomePath } from '../../home/resolve.js';
import { extendUiSession } from '../../home/token.js';
import { callerOf } from '../../http/auth.js';
import { assertReceptionistAllowed, ForbiddenOperationError, OperationError } from '../../operations/registry.js';
import type { AnyOperation, OperationRegistry, OperationServices } from '../../operations/types.js';
import { chooseModel, type InstallModel, modelChoices, tryInstallModel } from '../../setup-chat/model.js';
import { hasRegistry } from '../../setup-chat/store.js';
import { apiError } from '../api/errors.js';
import type { PendingApproval } from '../approvals/port.js';
import { createTerminalApprovals } from '../approvals/terminal.js';
import { isSameOrigin, type OriginPolicy } from '../guards.js';
import { buildUntrustedEnvelope } from '../untrusted.js';
import { BROWSER_OPERATIONS } from './browser-operations.js';

export const APPROVAL_ROUTE = '/api/v1/ui/approval';
export const MODEL_ROUTE = '/api/v1/ui/model';
/** Links the install's Flayr account with a device code (s20-flayr-link, D112). */
export const FLAYR_ROUTE = '/api/v1/ui/flayr';

/** Admin operations no screen asks for by name, but whose approvals a person meets while setting up. */
const ALSO_IN_THE_BROWSER = new Set([
  'assistants.set',
  'channels.audience',
  'contacts.forget',
  'contacts.identities.link',
  'operator_address.set',
  'outreach.unmark',
  'roles.assign',
  'settings.adapter',
  'trust.promote',
]);

export const ONLY_AT_THE_TERMINAL = 'This one is approved at a terminal on the machine that runs Cardea.';

/**
 * True when `op` is decided at a terminal only: it needs a code or a key typed there, it is confirmed part by
 * part there, or it is an admin change outside setup (tokens, updates, money, another agent let in).
 */
export function terminalOnly(op: AnyOperation | undefined, input: unknown, services: OperationServices): boolean {
  if (op === undefined || op.terminalCode === true || op.confirm?.batch !== undefined) return true;
  if (op.scopes.includes('admin') && !Object.hasOwn(BROWSER_OPERATIONS, op.name) && !ALSO_IN_THE_BROWSER.has(op.name)) {
    return true;
  }
  const parsed = op.input.safeParse(input);
  return !parsed.success || (op.terminalSecrets?.(parsed.data, services) ?? []).length > 0;
}

/** `terminalOnly`, and what the operation itself says for this input (`terminalOnlyWhen`); a throw counts as yes. */
async function decidedAtTerminal(
  op: AnyOperation,
  input: unknown,
  services: OperationServices,
  home: HomePath,
): Promise<boolean> {
  if (terminalOnly(op, input, services)) return true;
  if (op.terminalOnlyWhen === undefined) return false;
  try {
    return await op.terminalOnlyWhen(op.input.parse(input), { home, services });
  } catch {
    return true;
  }
}

const approvalBody = z.strictObject({
  id: z.string().regex(/^[A-Za-z0-9_-]{16,64}$/),
  decision: z.enum(['show', 'approve', 'refuse']),
});

const modelBody = z.union([
  z.strictObject({}),
  z.strictObject({
    adapter: z.string().min(1).max(100),
    settings: z.record(z.string().max(64), z.union([z.string().max(500), z.boolean()])).default({}),
    // One line of printable characters: nothing that could start another line of the secret file.
    keys: z.record(z.string().max(64), z.string().regex(/^[\x21-\x7e]{1,4096}$/)).default({}),
  }),
]);

/** `{}` starts a link, `{ id }` reads how the started one stands. */
const flayrBody = z.union([z.strictObject({}), z.strictObject({ id: z.string().regex(/^[A-Za-z0-9_-]{16,64}$/) })]);

type FlayrLinkState = 'waiting' | FlayrLinkEnd | 'failed';

/** Waits like a timer that never holds the process open and ends at once when the link is stopped. */
function stoppableClock(signal: AbortSignal): FlayrLinkClock {
  return {
    now: () => Date.now(),
    sleep: (ms) =>
      new Promise((resolve) => {
        const timer = setTimeout(resolve, ms);
        timer.unref();
        signal.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            resolve();
          },
          { once: true },
        );
      }),
  };
}

export type SaveModel = (
  home: HomePath,
  choice: InstallModel,
  keys: ReadonlyMap<string, string>,
  surface: 'api',
) => Promise<void>;

export interface PersonRouteDeps {
  home: HomePath;
  policy: OriginPolicy;
  ops: OperationRegistry;
  /** Stores the install's model and its key. Handed in by `core/main.ts`: only settings/ writes settings. */
  saveModel: SaveModel;
  services: OperationServices;
  env: Record<string, string | undefined>;
}

export function registerPersonRoutes(app: FastifyInstance, deps: PersonRouteDeps): void {
  const { home, ops, services } = deps;
  const port = createTerminalApprovals({ home, ops, services });
  /** Approvals being decided now: a second click while the first still runs applies nothing twice. */
  const deciding = new Set<string>();
  /** The install's one Flayr link in progress; a new start stops the one before. Holds no key. */
  let flayrLink: { id: string; state: FlayrLinkState; stop: AbortController } | undefined;
  app.addHook('onClose', async () => flayrLink?.stop.abort());

  /** The signed-in browser session that may change things, or `undefined` once the refusal was sent. */
  function person(request: FastifyRequest, reply: FastifyReply) {
    reply.header('cache-control', 'no-store');
    const caller = callerOf(request);
    if (caller?.kind === 'ui' && caller.scopes.includes('write') && isSameOrigin(request, deps.policy)) return caller;
    void apiError(reply, 'forbidden');
    return undefined;
  }

  const reachesAll = (reach: readonly string[], slugs: readonly string[]) =>
    slugs.every((slug) => reach.includes(slug));

  /** True when the session may decide it: all of the install, or the one receptionist it is about. */
  function mayDecide(
    caller: { receptionists: readonly string[] },
    pending: PendingApproval,
    op: AnyOperation,
    input: unknown,
    slugs: readonly string[],
  ): boolean {
    if (reachesAll(caller.receptionists, slugs)) return true;
    if (pending.receptionistSlug === null || !caller.receptionists.includes(pending.receptionistSlug)) return false;
    try {
      assertReceptionistAllowed(op, input, { receptionists: [...caller.receptionists] });
      return true;
    } catch (error) {
      if (error instanceof ForbiddenOperationError) return false;
      throw error;
    }
  }

  app.post(APPROVAL_ROUTE, { bodyLimit: 1024 }, async (request, reply) => {
    const caller = person(request, reply);
    if (caller === undefined) return reply;
    const body = approvalBody.safeParse(request.body);
    if (!body.success) return apiError(reply, 'invalid_input');
    const { id, decision } = body.data;
    const pending = (await port.list()).find((one) => one.id === id);
    if (pending === undefined)
      return apiError(reply, 'invalid_input', 'It was already decided, or it ran out of time.');
    const input: unknown = JSON.parse(pending.inputJson);
    const op = ops.get(pending.operation);
    const slugs = (await services.listReceptionists(home)).map((row) => row.slug);
    if (op !== undefined && !mayDecide(caller, pending, op, input, slugs)) return apiError(reply, 'forbidden');
    if (op === undefined) return apiError(reply, 'forbidden', ONLY_AT_THE_TERMINAL);
    if (decision === 'show') {
      const only = await decidedAtTerminal(op, input, services, home);
      return {
        summary: pending.summary,
        details: only ? [] : (op.approvalDetails?.(op.input.parse(input) as never) ?? []),
        terminal_only: only,
      };
    }
    if (deciding.has(id)) return apiError(reply, 'invalid_input', 'This is being applied now.');
    deciding.add(id);
    try {
      if (decision === 'refuse') {
        const refused = await port.refuse(id, caller.id);
        return refused.ok ? { refused: true } : apiError(reply, 'invalid_input', refused.message);
      }
      if (await decidedAtTerminal(op, input, services, home)) return apiError(reply, 'forbidden', ONLY_AT_THE_TERMINAL);
      const result = await port.approve(id, caller.id);
      if (!result.ok) return apiError(reply, 'invalid_input', result.message);
      // Somebody who reached the whole install goes on to what they just made.
      if (reachesAll(caller.receptionists, slugs)) {
        for (const row of await services.listReceptionists(home)) extendUiSession(home, caller.id, row.slug);
      }
      return buildUntrustedEnvelope(op.output, result.output, {
        ...(op.outputByteCap !== undefined ? { maxOutputBytes: op.outputByteCap } : {}),
      });
    } catch (error) {
      if (error instanceof OperationError) return apiError(reply, 'invalid_input', error.message);
      throw error;
    } finally {
      deciding.delete(id);
    }
  });

  app.post(MODEL_ROUTE, { bodyLimit: 16 * 1024 }, async (request, reply) => {
    const caller = person(request, reply);
    if (caller === undefined) return reply;
    const registry: Registry | undefined = services.wizard?.registry;
    if (registry === undefined || !hasRegistry(home)) return apiError(reply, 'unsupported_surface');
    const body = modelBody.safeParse(request.body);
    if (!body.success) return apiError(reply, 'invalid_input', 'That does not look like a key. Copy it again.');
    // One key for the whole install: only for somebody who reaches all of it.
    const slugs = (await services.listReceptionists(home)).map((row) => row.slug);
    if (!reachesAll(caller.receptionists, slugs)) return apiError(reply, 'forbidden');
    if (!('adapter' in body.data)) return { providers: modelChoices(registry) };
    const chosen = chooseModel(registry, body.data.adapter, body.data.settings, new Set(Object.keys(body.data.keys)));
    if (!chosen.ok) return apiError(reply, 'invalid_input', chosen.message);
    await deps.saveModel(home, chosen.choice, new Map(Object.entries(body.data.keys)), 'api');
    const failure = await tryInstallModel(home, registry, deps.env, chosen.choice);
    return failure === undefined ? { stored: true, answers: true } : { stored: true, answers: false, problem: failure };
  });

  // The key goes from Flayr to the install's secret store inside the poll; no answer here holds it.
  app.post(FLAYR_ROUTE, { bodyLimit: 1024 }, async (request, reply) => {
    const caller = person(request, reply);
    if (caller === undefined) return reply;
    const body = flayrBody.safeParse(request.body);
    if (!body.success) return apiError(reply, 'invalid_input');
    // One account for the whole install: only for somebody who reaches all of it.
    const slugs = (await services.listReceptionists(home)).map((row) => row.slug);
    if (!reachesAll(caller.receptionists, slugs)) return apiError(reply, 'forbidden');
    if ('id' in body.data) {
      if (flayrLink?.id !== body.data.id) return apiError(reply, 'invalid_input', 'This link ended. Start again.');
      return { state: flayrLink.state };
    }
    flayrLink?.stop.abort();
    flayrLink = undefined;
    let grant: Awaited<ReturnType<typeof startFlayrLink>>;
    try {
      grant = await startFlayrLink(home);
    } catch (error) {
      if (error instanceof FlayrLinkError) return apiError(reply, 'invalid_input', error.message);
      throw error;
    }
    const link = {
      id: randomBytes(18).toString('base64url'),
      state: 'waiting' as FlayrLinkState,
      stop: new AbortController(),
    };
    flayrLink = link;
    pollFlayrLink(home, grant, stoppableClock(link.stop.signal), link.stop.signal).then(
      (end) => {
        link.state = end;
      },
      () => {
        link.state = 'failed';
      },
    );
    return {
      id: link.id,
      user_code: grant.code.user_code,
      verification_uri: grant.code.verification_uri,
      verification_uri_complete: grant.code.verification_uri_complete,
      expires_at: new Date(grant.code.expires_at).toISOString(),
    };
  });
}
