// The grammar of an adapter's route templates (S1.70). The registry applies it when it is built, and
// the application's public mount builds its paths from the same rules, so the two cannot drift.
// A template is static: a fixed suffix under a prefix the core owns, never a pattern.

/** A route template as the grammar reads it; `RouteTemplate` in the descriptor has this shape. */
export interface RouteTemplateShape {
  kind: 'http' | 'ws';
  method: 'GET' | 'POST';
  pathSuffix: string;
  rawBody?: true;
}

/** A path suffix: 1 to 32 of `a-z`, `0-9` and `-`. No slash, no wildcard, no parameter. */
export const ROUTE_SUFFIX_GRAMMAR = /^[a-z0-9-]{1,32}$/;

/** The most templates one adapter may declare. */
export const MAX_ROUTE_TEMPLATES = 11;

const TEMPLATE_KEYS = ['kind', 'method', 'pathSuffix', 'rawBody'];

/**
 * Why a descriptor's `routes` value is refused, or `undefined` when it is well formed. The rules:
 * a list of at most `MAX_ROUTE_TEMPLATES` templates; each has `kind` `http` or `ws`, `method` `GET` or `POST`
 * (a `ws` template is always `GET`), a `pathSuffix` of 1 to 32 of `a-z`, `0-9` and `-`, and
 * `rawBody: true` only on a `POST`; no other key; no two templates share kind, method and suffix.
 * The reason never echoes more than the suffix it refuses.
 */
export function routesViolation(routes: unknown): string | undefined {
  if (!Array.isArray(routes)) return 'routes must be a list of route templates';
  if (routes.length > MAX_ROUTE_TEMPLATES) {
    return `routes holds ${routes.length} templates; at most ${MAX_ROUTE_TEMPLATES} are allowed`;
  }
  const seen = new Set<string>();
  for (const [index, entry] of routes.entries()) {
    const at = `routes[${index}]`;
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return `${at} is not a route template`;
    const template = entry as Record<string, unknown>;
    const extra = Object.keys(template).find((key) => !TEMPLATE_KEYS.includes(key));
    if (extra !== undefined) return `${at} has a key that is not kind, method, pathSuffix or rawBody`;
    const { kind, method, pathSuffix, rawBody } = template;
    if (kind !== 'http' && kind !== 'ws') return `${at}.kind must be "http" or "ws"`;
    if (method !== 'GET' && method !== 'POST') return `${at}.method must be "GET" or "POST"`;
    if (kind === 'ws' && method !== 'GET') return `${at} is a ws template, which must use GET`;
    if (typeof pathSuffix !== 'string' || !ROUTE_SUFFIX_GRAMMAR.test(pathSuffix)) {
      return `${at}.pathSuffix must be 1 to 32 of a-z, 0-9 and "-" (no slash, wildcard or parameter)`;
    }
    if (rawBody !== undefined && rawBody !== true) return `${at}.rawBody must be true or absent`;
    if (rawBody === true && (kind !== 'http' || method !== 'POST')) {
      return `${at}.rawBody is allowed only on an http POST template`;
    }
    const key = `${kind} ${method} ${pathSuffix}`;
    if (seen.has(key)) return `${at} repeats ${kind} ${method} ${pathSuffix}`;
    seen.add(key);
  }
  return undefined;
}
