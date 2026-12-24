// Incoming calls through the install desk (S13.20, PANT-3243, D103): the phone channel's `deskAnswer`
// port for one receptionist.
//
// Only the receptionist named as the install's call connection asks the desk; every other receptionist,
// and every receptionist while no call connection is enrolled, answers its own calls exactly as before
// (single-owner mode). The desk sees the call id, the caller's opaque contact id and the carrier's
// assurance, never the number. A destination counts as able to take a call only when it is ready and has
// a phone route of its own; the redirect goes to that route, which screens the call with its own
// safeguards. Anything that fails here means this receptionist answers the call itself.
import { PHONE_TWILIO_ID } from '../adapters/channel/phone-twilio/adapter.js';
import type { PhoneCallDeps } from '../adapters/channel/phone-twilio/handlers.js';
import { activeDeskConnection, createDeskRouter, DESK_CALL_BUDGET_MS } from '../desk/intake.js';
import type { HomePath } from '../home/resolve.js';
import { parseSlug } from '../store/slug.js';
import { openSystemStore } from '../store/system-store.js';

/** The phone route of a ready receptionist of this install, or undefined when it cannot take a call. */
async function phoneRoute(home: HomePath, slug: string): Promise<string | undefined> {
  const parsed = parseSlug(slug);
  if (!parsed.ok) return undefined;
  const system = await openSystemStore(home);
  try {
    const row = await system.getReceptionist(parsed.slug);
    if (row === undefined || row.state !== 'ready') return undefined;
    const bindings = await system.listRouteBindings(row.id);
    return bindings.find((b) => b.adapterId === PHONE_TWILIO_ID)?.routeId;
  } finally {
    await system.close();
  }
}

export function deskCallAnswer(
  home: HomePath,
  slug: string,
  opts: { budgetMs?: number } = {},
): NonNullable<PhoneCallDeps['deskAnswer']> {
  const router = createDeskRouter(home, {
    // Calls take code facts only; nothing on a call is classified, triaged or delivered as text.
    facts: async () => ({ verdict: 'clear', flags: [] }),
    classify: async () => 'unknown',
    targetState: async (to) => ((await phoneRoute(home, to)) === undefined ? 'unavailable' : 'ready'),
    deliver: async () => {
      throw new Error('a call is never delivered as text');
    },
    // A call is never screened: the screener's question, thank-you and quarantine are text drafts.
    targetType: async () => undefined,
    drafts: async () => false,
    draftFixed: async () => {
      throw new Error('a call is never screened');
    },
    revoke: async () => {},
    quarantine: async () => {},
  });
  return async (call) => {
    const connection = await activeDeskConnection(home, 'call');
    if (connection === undefined || connection.account !== slug) return undefined;
    const decided = await router.admitCall(
      {
        connectionId: connection.connectionId,
        callId: call.callSid,
        caller: call.contactId,
        flags: [call.assurance],
        verdict: 'clear',
      },
      { budgetMs: opts.budgetMs ?? DESK_CALL_BUDGET_MS },
    );
    if (decided.answer === slug) return undefined;
    return phoneRoute(home, decided.answer);
  };
}
