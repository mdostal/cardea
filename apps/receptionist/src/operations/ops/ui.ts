// Browser sessions of the operator UI (ui-auth-session). `ui.sessions.list` shows the signed-in
// browsers; `ui.sessions.revoke` signs one out, and a running service refuses its token on the next
// request. `cardea ui pair` is not an operation: it prints a pairing code, so it is terminal only
// (operations/interactive/ui-pair.ts, listed in operations/exclusions.ts).
import { z } from 'zod';
import { listUiSessions, revokeUiSession, UI_SCOPES } from '../../home/token.js';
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
        created_at: s.createdAt,
        expires_at: s.expiresAt,
      })),
    };
  },
};

/** What `ui.sessions.revoke` asks the caller to confirm, word for word. */
export function revokeSentence(id: string): string {
  return `Sign out the browser session ${id}; it stops working on its next request and its push subscription is deleted.`;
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
    'Sign a browser out of the operator UI; its token stops working on the next request, without a restart, and its push subscription is deleted with it.',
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
    if (!revokeUiSession(ctx.home, id)) {
      throw new OperationError(`There is no browser session ${id}. Run \`cardea ui sessions list\` to see them.`);
    }
    await ctx.services.recordUiAudit?.(ctx.home, 'ui_session_revoked');
    return { revoked: true, id };
  },
};
