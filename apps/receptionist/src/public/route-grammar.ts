// The route grammar as the public mount uses it (S1.70). The rules themselves live in the engine,
// beside the registry that enforces them when it is built; this module adds the two path prefixes
// the core owns and the lookup of one template. An adapter never chooses a path: it names a suffix.
import {
  MAX_ROUTE_TEMPLATES,
  ROUTE_SUFFIX_GRAMMAR,
  type RouteTemplateShape,
  routesViolation,
} from '@cardea/conversation';

export { MAX_ROUTE_TEMPLATES, ROUTE_SUFFIX_GRAMMAR, type RouteTemplateShape, routesViolation };

/** Where `http` templates are mounted: `/hooks/<routeId>/<suffix>`. */
export const HTTP_ROUTE_PREFIX = '/hooks';
/** Where `ws` templates are mounted: `/ws/<routeId>/<suffix>`. */
export const WS_ROUTE_PREFIX = '/ws';

/** Returns `input` when it is a well-formed path suffix, otherwise `undefined`. */
export function parseRouteSuffix(input: unknown): string | undefined {
  return typeof input === 'string' && ROUTE_SUFFIX_GRAMMAR.test(input) ? input : undefined;
}

/**
 * The path of one template for one route id, to append to the public base address. It is what an
 * adapter hands a carrier as its webhook or socket address.
 */
export function publicRoutePath(kind: RouteTemplateShape['kind'], routeId: string, pathSuffix: string): string {
  return `${kind === 'ws' ? WS_ROUTE_PREFIX : HTTP_ROUTE_PREFIX}/${routeId}/${pathSuffix}`;
}

/** The template that declares exactly this kind, method and suffix, or `undefined`. */
export function findTemplate(
  routes: readonly RouteTemplateShape[],
  kind: RouteTemplateShape['kind'],
  method: string,
  pathSuffix: string,
): RouteTemplateShape | undefined {
  return routes.find((route) => route.kind === kind && route.method === method && route.pathSuffix === pathSuffix);
}
