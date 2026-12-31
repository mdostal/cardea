// Browser sessions of the operator UI (ui-auth-session). `ui.sessions.list` shows the signed-in
// browsers; `ui.sessions.revoke` signs one out, and a running service refuses its token on the next
// request. `cardea ui pair` is not an operation: it prints a pairing code, so it is terminal only
// (operations/interactive/ui-pair.ts, listed in operations/exclusions.ts).
import { z } from 'zod';
import { createLocalSecretBackend } from '../../adapters/secrets-local.js';
import { recordOperationAudit } from '../../control/audit.js';
import { listUiSessions, revokeUiSession, setUiSessionPush, UI_SCOPES } from '../../home/token.js';
import { withdrawApprovedBy } from '../../panel/passes.js';
import { ensureVapidKeys } from '../../push/vapid.js';
import { OperationError } from '../registry.js';
import type { Operation } from '../types.js';

const sessionId = z.string().regex(/^ui_[0-9a-f]{16}$/, 'a session id such as ui_0123456789abcdef');

const listInput = z.strictObject({});
const listOutput = z.strictObject({
  sessions: z.array(
    z.strictObject({
      id: z.string(),
      device: z.string(),
      receptionists: z.array(z.string()),
      scopes: z.array(z.enum(UI_SCOPES)),
      /** The browser said at sign-in that it runs as the installed app; display only, never a permission. */
      installed: z.boolean(),
      /** Whether the session holds a push subscription (s12-push); revoking the session deletes it. */
      push: z.boolean(),
      /** `door`: signed in at the shared page for several companies, not here (PANT-4908). */
      via: z.enum(['page', 'door']),
      created_at: z.string(),
      expires_at: z.string(),
    }),
  ),
});

export const uiSessionsListOperation: Operation<typeof listInput, typeof listOutput> = {
  name: 'ui.sessions.list',
  description:
    'List the browsers signed in to the operator UI, with their device label, whether each runs as the installed app and holds a push subscription, and expiry.',
  input: listInput,
  output: listOutput,
  surfaces: { cli: true, api: true, mcp: true },
  scopes: ['read'],
  mutates: false,
  async handler(ctx) {
    return {
      sessions: listUiSessions(ctx.home).map((s) => ({
        id: s.id,
        device: s.device,
        receptionists: [...s.receptionists],
        scopes: [...s.scopes],
        installed: s.installed,
        push: s.push,
        via: s.via,
        created_at: s.createdAt,
        expires_at: s.expiresAt,
      })),
    };
  },
};

/** What `ui.sessions.revoke` asks the caller to confirm, word for word. */
export function revokeSentence(id: string): string {
  return `Sign out the browser session ${id}; it stops working on its next request and its push subscription is deleted. Google Meet panels it approved close too.`;
}

const revokeInput = z.strictObject({
  id: sessionId,
  /** The confirmation text, as the operator UI sends it back; the CLI confirms with a prompt or --yes. */
  confirm: z.string().optional(),
});
const revokeOutput = z.strictObject({ revoked: z.literal(true), id: z.string() });

export const uiSessionsRevokeOperation: Operation<typeof revokeInput, typeof revokeOutput> = {
  name: 'ui.sessions.revoke',
  description:
    'Sign a browser out of the operator UI; its token stops working on the next request, without a restart, and its push subscription is deleted with it. The passes of the Google Meet panels it approved are withdrawn.',
  input: revokeInput,
  output: revokeOutput,
  surfaces: { cli: true, api: true, mcp: true },
  scopes: ['write'],
  mutates: true,
  confirm: {
    required: (input) => input.confirm !== revokeSentence(input.id),
    describe: (input) => revokeSentence(input.id),
    scriptable: true,
  },
  async handler(ctx, { id }) {
    const session = listUiSessions(ctx.home).find((one) => one.id === id);
    if (!revokeUiSession(ctx.home, id)) {
      throw new OperationError(`There is no browser session ${id}. Run \`cardea ui sessions list\` to see them.`);
    }
    withdrawApprovedBy(ctx.home, id);
    await ctx.services.recordUiAudit?.(ctx.home, 'ui_session_revoked');
    // Whose it was: the row stays when the record is gone, so an approval of this device keeps its name.
    if (session?.via === 'door')
      await recordOperationAudit({
        home: ctx.home,
        operation: 'door.session.remove',
        via: ctx.via,
        tokenId: id,
        client: session.device,
      });
    return { revoked: true, id };
  },
};

// Web push to a browser session (s12-push). The browser asks for the install's public VAPID key,
// subscribes with its push service, and hands the subscription to `ui.push.subscribe`; a push then
// carries `{kind, id}` only. A browser reaches its own session alone; the CLI and MCP name one. A
// session's subscription is deleted with the session, and a push service that says it is gone has it
// deleted too.

/** The browser session a push operation acts on: the caller's own, or the one named off the browser. */
function pushSessionOf(ctx: { tokenId?: string }, named: string | undefined): string {
  const own = ctx.tokenId !== undefined && /^ui_[0-9a-f]{16}$/.test(ctx.tokenId) ? ctx.tokenId : undefined;
  if (own !== undefined) {
    if (named !== undefined && named !== own) throw new OperationError('A browser can change only its own push.');
    return own;
  }
  if (named === undefined) {
    throw new OperationError('Name the browser session with --session; `cardea ui sessions list` shows them.');
  }
  return named;
}

/** The 65-byte uncompressed P-256 point and the 16-byte secret a browser's subscription holds. */
const base64urlOf = (bytes: number, what: string) =>
  z
    .string()
    .regex(/^[A-Za-z0-9_-]+={0,2}$/, `${what} must be base64url`)
    .refine((value) => Buffer.from(value, 'base64url').length === bytes, `${what} must be ${bytes} bytes`);

/** Where the service will POST: a public `https:` push service, never this machine or a bare address. */
const pushEndpoint = z
  .string()
  .max(2048)
  .refine((value) => {
    try {
      const url = new URL(value);
      const host = url.hostname.toLowerCase();
      return (
        url.protocol === 'https:' &&
        url.username === '' &&
        url.password === '' &&
        host.includes('.') &&
        host !== 'localhost' &&
        !host.endsWith('.localhost') &&
        !/^[\d.]+$/.test(host) &&
        !host.startsWith('[')
      );
    } catch {
      return false;
    }
  }, 'the endpoint must be an https address of a push service');

const keyInput = z.strictObject({});
const keyOutput = z.strictObject({ public_key: z.string() });

export const uiPushKeyOperation: Operation<typeof keyInput, typeof keyOutput> = {
  name: 'ui.push.key',
  description:
    "The install's public VAPID key, which a browser subscribes to web push with; the first call makes the key pair and stores it in the secrets backend.",
  input: keyInput,
  output: keyOutput,
  surfaces: { cli: true, api: true, mcp: true },
  scopes: ['write'],
  mutates: true,
  async handler(ctx) {
    const { keys } = await ensureVapidKeys(createLocalSecretBackend({ home: ctx.home, env: {} }));
    return { public_key: keys.publicKey };
  },
};

const subscribeInput = z.strictObject({
  /** The browser session; a browser leaves it out and subscribes its own. */
  session: sessionId.optional(),
  endpoint: pushEndpoint,
  keys: z.strictObject({ p256dh: base64urlOf(65, 'p256dh'), auth: base64urlOf(16, 'auth') }),
});
const subscribeOutput = z.strictObject({ subscribed: z.literal(true), session: z.string() });

export const uiPushSubscribeOperation: Operation<typeof subscribeInput, typeof subscribeOutput> = {
  name: 'ui.push.subscribe',
  description:
    "Store a browser session's web push subscription, replacing any it had. Pushes carry only a kind and an id; the subscription is deleted with the session.",
  input: subscribeInput,
  output: subscribeOutput,
  surfaces: { cli: true, api: true, mcp: true },
  scopes: ['write'],
  mutates: true,
  async handler(ctx, input) {
    const session = pushSessionOf(ctx, input.session);
    if (!setUiSessionPush(ctx.home, session, { endpoint: input.endpoint, keys: input.keys })) {
      throw new OperationError(`There is no browser session ${session}. Run \`cardea ui sessions list\` to see them.`);
    }
    return { subscribed: true, session };
  },
};

const unsubscribeInput = z.strictObject({ session: sessionId.optional() });
const unsubscribeOutput = z.strictObject({ unsubscribed: z.literal(true), session: z.string() });

export const uiPushUnsubscribeOperation: Operation<typeof unsubscribeInput, typeof unsubscribeOutput> = {
  name: 'ui.push.unsubscribe',
  description: "Delete a browser session's web push subscription; the session stays signed in.",
  input: unsubscribeInput,
  output: unsubscribeOutput,
  surfaces: { cli: true, api: true, mcp: true },
  scopes: ['write'],
  mutates: true,
  async handler(ctx, input) {
    const session = pushSessionOf(ctx, input.session);
    if (!setUiSessionPush(ctx.home, session, null)) {
      throw new OperationError(`There is no browser session ${session}. Run \`cardea ui sessions list\` to see them.`);
    }
    return { unsubscribed: true, session };
  },
};
