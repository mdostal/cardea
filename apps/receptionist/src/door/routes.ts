// Which calls the shared page passes on to a company (PANT-4909, D250, D255). It is a list of exact routes with their
// method, and beside it the list of what is refused, each with the sentence that says where it is done. A route that is
// on neither is not passed on, and test/door/routes.test.ts fails for it, so a new route is decided on and never slips
// through. Operations pass by name against a list of refusals: what a browser may call at all the company decides
// itself (control/ui/browser-operations.ts).
// Route path literals kept inline (tested against the real operator listener in test/door/routes.test.ts)
// so the door service does not import the voice, events-stream or audit/SQLite stacks into memory.
const EVENTS_STREAM_ROUTE = '/api/v1/events/stream';
const VOICE_ROUTE = '/api/v1/ui/voice';
const DOOR_SESSION_ROUTE = '/api/v1/door/session';
const DOOR_SESSION_END_ROUTE = '/api/v1/door/session/end';
const DOOR_HELLO_ROUTE = '/api/v1/door/hello';

export interface PassedRoute {
  method: 'GET' | 'POST';
  url: string;
  /** Open for as long as the page looks at it: counted against the device's limit. */
  stream?: true;
  /** A socket: never passed on as a plain request. */
  socket?: true;
}

const OPERATIONS = '/api/v1/operations/';

export const PASSED_ROUTES: readonly PassedRoute[] = [
  { method: 'GET', url: '/health' },
  { method: 'GET', url: '/api/v1/status' },
  { method: 'GET', url: EVENTS_STREAM_ROUTE, stream: true },
  { method: 'GET', url: '/api/live/:session/camera' },
  { method: 'GET', url: '/api/live/:session/room' },
  { method: 'GET', url: '/api/live/:session/voice', stream: true },
  { method: 'GET', url: '/api/v1/characters/:ref/model' },
  { method: 'GET', url: '/api/v1/calls/:slug/:id/recording' },
  { method: 'GET', url: VOICE_ROUTE, socket: true },
  { method: 'GET', url: '/api/v1/ui/dictation', socket: true },
  ...[
    'approval',
    'booking',
    'flayr',
    'joiner-sign-in',
    'key',
    'model',
    'operator-phone',
    'phone',
    'remove-setup-helper',
    'setup-follow-up',
  ].map((name) => ({ method: 'POST' as const, url: `/api/v1/ui/${name}` })),
];

const OWN_PAGE = "Open this company's own page on the computer Cardea runs on for this.";
const SIGN_IN = 'Signing in and adding a device are done once for all your companies, at the shared address.';
const GOOGLE = "Connecting Google works on this company's own page only: Google sends you back to that address.";
const PANEL = "The panel in Google Meet belongs to this company's own address. Open its own page for it.";
const CLIENTS = "Other programs use this company's own address, with a token of that company.";

/** Routes of a company that are never passed on, by method and route, and where each thing is done. */
export const REFUSED_ROUTES: Readonly<Record<string, string>> = {
  'POST /api/v1/ui/session': SIGN_IN,
  'POST /api/v1/ui/device': SIGN_IN,
  'POST /api/v1/ui/here': SIGN_IN,
  'POST /api/v1/ui/installs': OWN_PAGE,
  'POST /api/v1/ui/google': GOOGLE,
  'GET /api/v1/ui/google/return': GOOGLE,
  'POST /api/v1/ui/panel': PANEL,
  'GET /meet-panel': PANEL,
  ...Object.fromEntries(
    ['ask', 'code', 'meeting', 'notes', 'pass', 'stop'].map((name) => [`POST /api/v1/panel/${name}`, PANEL]),
  ),
  'GET /api/v1/openapi.json': CLIENTS,
  'GET /mcp': CLIENTS,
  'POST /mcp': CLIENTS,
  [`POST ${DOOR_SESSION_ROUTE}`]: OWN_PAGE,
  [`POST ${DOOR_SESSION_END_ROUTE}`]: OWN_PAGE,
  [`GET ${DOOR_HELLO_ROUTE}`]: OWN_PAGE,
  // The page itself comes from the shared address, never from a company.
  'GET /': OWN_PAGE,
  'GET /ui': OWN_PAGE,
  'GET /ui/': OWN_PAGE,
  'GET /ui/*': OWN_PAGE,
  // Questions other programs on that computer ask it.
  'GET /_cardea/operator-address/:id': OWN_PAGE,
  'GET /_cardea/certificate': OWN_PAGE,
};

/** Operations that change the computer or the address the company itself runs at. */
export const REFUSED_OPERATIONS: Readonly<Record<string, string>> = {
  'where.move': OWN_PAGE,
  'where.service.install': OWN_PAGE,
  'operator_address.set': OWN_PAGE,
  'update.apply': OWN_PAGE,
};

/** One part of a path that names a conversation, a call or a character. A colon comes as the browser writes it. */
const ID = '(?:[A-Za-z0-9_.:-]|%3A)+';
const patterns = PASSED_ROUTES.map((route) => ({
  route,
  matches: new RegExp(`^${route.url.replace(/[.]/g, '\\.').replace(/:[a-z]+/g, ID)}$`),
}));

export type Decision =
  | { pass: PassedRoute; name: string }
  | { refused: string; name: string }
  /** On no list. */
  | undefined;

/** What happens to `method path` of a company; `path` as it came, without its query, and not odd (`oddPath`). */
export function decide(method: string, path: string): Decision {
  if (method === 'POST' && path.startsWith(OPERATIONS)) {
    const name = path.slice(OPERATIONS.length);
    if (!/^[a-z0-9_.]+$/.test(name)) return undefined;
    const refused = Object.hasOwn(REFUSED_OPERATIONS, name) ? REFUSED_OPERATIONS[name] : undefined;
    return refused === undefined ? { pass: { method: 'POST', url: path }, name: path } : { refused, name: path };
  }
  const found = patterns.find(({ route, matches }) => route.method === method && matches.test(path));
  if (found !== undefined) return { pass: found.route, name: found.route.url };
  const key = `${method} ${path}`;
  const refused = Object.hasOwn(REFUSED_ROUTES, key) ? REFUSED_ROUTES[key] : undefined;
  return refused === undefined ? undefined : { refused, name: path };
}

/**
 * True for a path that two programs could read in two ways: something escaped, an empty part, a backslash, a
 * semicolon or a part of dots. The one escape let through is the colon in the number of a conversation.
 */
export function oddPath(path: string): boolean {
  return /[^\x21-\x7e]|[%\\;]|\/\/|\/\.{1,2}(?:\/|$)/.test(path.replaceAll('%3A', ''));
}

/** The company and the rest of a path below `/ui/c/`; undefined for one that names no company. */
export function companyPath(path: string): { tag: string; rest: string } | undefined {
  const found = /^\/ui\/c\/([a-z0-9]{12})(\/.*)$/.exec(path);
  return found === null ? undefined : { tag: found[1] as string, rest: found[2] as string };
}
