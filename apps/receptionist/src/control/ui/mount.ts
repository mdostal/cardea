// What the operator listener adds for the operator UI (ui-auth-session): the shell, the pairing
// exchange, and the `ui` token resolver. Built by the composition root
// (core/main.ts) and handed to createOperatorServer, so `http/` imports nothing from here.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { SignInView } from '../../adapters/index.js';
import type { StreamingStt } from '../../contracts/meeting.js';
import { type InstallsList, NO_INSTALLS } from '../../home/installs-list.js';
import type { HomePath } from '../../home/resolve.js';
import { createUiSessionReader } from '../../home/token.js';
import type { OpenRoute, OperatorUiMount } from '../../http/operator.js';
import type { OperationRegistry, OperationServices, UiAuditKind } from '../../operations/types.js';
import type { NewHome } from '../../where/new-home.js';
import { allowedHostsFrom } from '../guards.js';
import { registerBookingRoute } from './booking-route.js';
import { registerDeviceRoute } from './device-route.js';
import { DICTATION_ROUTE, registerDictationRoute } from './dictation-route.js';
import { DOOR_OPEN_ROUTES, registerDoorRoutes } from './door-route.js';
import { registerFollowUp } from './follow-up-route.js';
import { createConsents, GOOGLE_RETURN_ROUTE } from './google-consent.js';
import { registerGoogleRoute } from './google-route.js';
import { registerInstallsRoute } from './installs-route.js';
import { registerOperatorPhoneRoute } from './operator-phone-route.js';
import { PANEL_OPEN_ROUTES, registerPanelRoutes } from './panel-route.js';
import { registerPersonRoutes, type SaveAdapterKeys, type SaveModel } from './person-route.js';
import { phonePage } from './phone-page.js';
import { registerPhoneRoute } from './phone-route.js';
import { registerSessionRoute, SESSION_ROUTE } from './session-route.js';
import { registerSignInRoute } from './sign-in-route.js';
import { registerUiShell, UI_SHELL_ROUTES } from './static.js';
import { isThisComputer, seesThisComputer } from './this-computer.js';
import { registerVoiceRoute, VOICE_ROUTE, type VoiceRouteDeps } from './voice-route.js';

/** The UI's routes that take no bearer token, each with the reason. */
export const UI_OPEN_ROUTES: readonly OpenRoute[] = [
  ...UI_SHELL_ROUTES.map((url) => ({
    url,
    reason: 'the operator UI shell: built static files only, and the browser holds no token before it signs in',
  })),
  {
    url: SESSION_ROUTE,
    reason:
      'the pairing exchange: a one-time code from `cardea ui pair` is the credential, or a loopback connection from the account Cardea runs as (PANT-3561); same origin, JSON and rate limited',
  },
  {
    url: VOICE_ROUTE,
    reason:
      'the Talk page voice socket: a browser cannot put a header on a WebSocket, so the signed-in session token is its first message; same origin, ui sessions with write only',
  },
  {
    url: DICTATION_ROUTE,
    reason:
      'speaking into a text box (PANT-3517): a browser cannot put a header on a WebSocket, so the signed-in session token is its first message; same origin, ui sessions with write only; words come back, sound is never kept',
  },
  {
    url: GOOGLE_RETURN_ROUTE,
    reason:
      "Google's consent answer for Gmail, the Google read and booking calendars and the install's one Google sign-in (PANT-3413, PANT-3414, PANT-3661): a page load from Google carries no token; the single-use 256-bit state given only to the signed-in session that approved, plus PKCE, is the credential",
  },
  ...PANEL_OPEN_ROUTES,
  ...DOOR_OPEN_ROUTES,
];

export interface OperatorUiOptions {
  openSignIn?: (slug: string) => Promise<SignInView>;
  /** What a signed-in person decides in the browser (D110): approvals, the model's key and adapter keys. */
  person: {
    ops: OperationRegistry;
    services: OperationServices;
    saveModel: SaveModel;
    saveKeys: SaveAdapterKeys;
    fetch?: typeof globalThis.fetch;
  };
  home: HomePath;
  env: Record<string, string | undefined>;
  /** The address the operator listener binds. */
  bindHost: string;
  /** Host names allowed beyond `CARDEA_UI_HOSTS`: the stored operator address (D92). */
  extraHosts?: (request: FastifyRequest) => readonly string[];
  audit(kind: UiAuditKind): Promise<void>;
  /** A receptionist's voice leg for the Talk page (PANT-3415), while its local voice runs. */
  bus?: VoiceRouteDeps['bus'];
  voice?: VoiceRouteDeps['leg'];
  /** A receptionist's speech-to-text for speaking into a text box (PANT-3517), as Talk by voice uses it. */
  dictation?: (slug: string) => Promise<StreamingStt | undefined>;
  /** The other Cardeas of this computer and adding one (s29-org-menu); without it the menu shows this install only. */
  installs?: {
    list: InstallsList;
    add?(name: string, ownPort: number): Promise<NewHome>;
    /** Whether a separate Cardea answers (PANT-3702); `answers` from home/install-probe.ts when left out. */
    probe?(address: string): Promise<boolean>;
  };
  /** Test seams. */
  dist?: string;
  clock?: () => number;
}

export function createOperatorUi(opts: OperatorUiOptions): OperatorUiMount {
  const readSession = createUiSessionReader(
    opts.home,
    opts.clock === undefined ? undefined : () => new Date(opts.clock?.() ?? Date.now()),
  );
  return {
    openRoutes: UI_OPEN_ROUTES,
    async resolveUiToken(presented) {
      const session = await readSession(presented);
      return session === undefined
        ? undefined
        : {
            id: session.id,
            scopes: session.scopes,
            receptionists: session.receptionists,
            ...(session.via === 'door' ? { throughDoor: true } : {}),
          };
    },
    register(app: FastifyInstance) {
      const policy = {
        bindHost: opts.bindHost,
        allowedHosts: allowedHostsFrom(opts.env),
        ...(opts.extraHosts === undefined ? {} : { extraHosts: opts.extraHosts }),
      };
      const everyone = async () =>
        (await opts.person.services.listReceptionists(opts.home)).map((one) => String(one.slug));
      // One set of waiting Google consents: the install's one sign-in comes back on the approvals' return route.
      const consents = createConsents();
      registerPersonRoutes(app, { home: opts.home, policy, env: opts.env, consents, ...opts.person });
      registerFollowUp(app, { home: opts.home, policy, ...opts.person });
      registerDeviceRoute(app, {
        home: opts.home,
        policy,
        thisComputer: (request) => isThisComputer(request, opts.env),
        receptionists: everyone,
        address: () => phonePage(opts.home, opts.person.services),
        ...(opts.clock === undefined ? {} : { clock: opts.clock }),
      });
      registerDoorRoutes(app, {
        home: opts.home,
        receptionists: async () =>
          (await opts.person.services.listReceptionists(opts.home)).map(({ slug, brand }) => ({
            slug: String(slug),
            brand,
          })),
        ...(opts.clock === undefined ? {} : { clock: opts.clock }),
      });
      registerInstallsRoute(app, {
        policy,
        sees: (request, reach, all) => seesThisComputer(request, opts.env, reach, all),
        receptionists: async () =>
          (await opts.person.services.listReceptionists(opts.home)).map((one) => ({
            slug: String(one.slug),
            brand: one.brand,
          })),
        list: opts.installs?.list ?? NO_INSTALLS,
        ...(opts.installs?.add === undefined ? {} : { add: opts.installs.add }),
        ...(opts.installs?.probe === undefined ? {} : { probe: opts.installs.probe }),
      });
      registerBookingRoute(app, {
        home: opts.home,
        policy,
        services: opts.person.services,
        ...(opts.clock === undefined ? {} : { now: opts.clock }),
      });
      registerGoogleRoute(app, {
        home: opts.home,
        policy,
        services: opts.person.services,
        consents,
        ...(opts.person.fetch === undefined ? {} : { fetch: opts.person.fetch }),
      });
      registerPhoneRoute(app, { home: opts.home, policy, ...opts.person });
      registerOperatorPhoneRoute(app, { home: opts.home, policy, services: opts.person.services });
      registerPanelRoutes(app, {
        home: opts.home,
        policy,
        ops: opts.person.ops,
        services: opts.person.services,
        ...(opts.dist === undefined ? {} : { dist: opts.dist }),
        ...(opts.clock === undefined ? {} : { clock: opts.clock }),
      });
      registerUiShell(app, opts.dist === undefined ? {} : { dist: opts.dist });
      registerVoiceRoute(app, {
        ...(opts.bus ? { bus: opts.bus } : {}),
        policy,
        readSession: async (presented) => {
          const session = await readSession(presented);
          return session && { id: session.id, scopes: session.scopes, receptionists: session.receptionists };
        },
        leg: (slug, how) => opts.voice?.(slug, how),
      });
      registerDictationRoute(app, {
        policy,
        readSession: async (presented) => {
          const session = await readSession(presented);
          return session && { id: session.id, scopes: session.scopes, receptionists: session.receptionists };
        },
        listen: async (slug) => opts.dictation?.(slug),
      });
      if (opts.openSignIn) registerSignInRoute(app, opts.home, policy, opts.openSignIn);
      registerSessionRoute(app, {
        home: opts.home,
        policy,
        audit: opts.audit,
        thisComputer: (request) => isThisComputer(request, opts.env),
        receptionists: everyone,
        ...(opts.clock === undefined ? {} : { clock: opts.clock }),
      });
    },
  };
}
