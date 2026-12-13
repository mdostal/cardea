// Route bindings (S1.71): which receptionist and adapter an opaque route id belongs to. The rows
// live in the registry (`route_bindings`); this module never opens it. The composition root hands in
// the two store functions, so the public side reaches a binding only through `resolveBinding`.
import { newRouteId, parseRouteId } from './route-id.js';

/** One binding: a route id, and the one receptionist and adapter it reaches. */
export interface RouteBinding {
  routeId: string;
  /** The receptionist's registry id. */
  receptionistId: string;
  /** The receptionist's scope id, as the resolver names it. Never part of a public path. */
  scopeId: string;
  adapterId: string;
}

/** The slice of the registry store this module needs; `SystemStore` has it. */
export interface BindingStore {
  findRouteBinding(
    routeId: string,
  ): Promise<{ routeId: string; receptionistId: string; slug: string; adapterId: string } | undefined>;
  ensureRouteBinding(input: {
    routeId: string;
    receptionistId: string;
    adapterId: string;
  }): Promise<{ routeId: string; receptionistId: string; slug: string; adapterId: string }>;
}

export interface RouteBindings {
  /**
   * The route id of one receptionist and adapter, created on first use and returned unchanged after
   * that. Called by trusted code only (the wizard, a start hook); never with a value from a request.
   */
  bindRoute(scope: { receptionistId: string }, adapterId: string): Promise<RouteBinding>;
  /**
   * The binding of a route id taken from a public path, or `undefined`. Untrusted input: anything
   * that is not shaped like a route id (a slug, a receptionist id, uppercase, the wrong length)
   * returns `undefined` without a lookup, and a well-formed id matches only its own row, so one id
   * never reaches a second receptionist.
   */
  resolveBinding(routeId: unknown): Promise<RouteBinding | undefined>;
}

export function createRouteBindings(store: BindingStore): RouteBindings {
  const toBinding = (row: { routeId: string; receptionistId: string; slug: string; adapterId: string }) => ({
    routeId: row.routeId,
    receptionistId: row.receptionistId,
    scopeId: row.slug,
    adapterId: row.adapterId,
  });
  return {
    async bindRoute(scope, adapterId) {
      return toBinding(
        await store.ensureRouteBinding({ routeId: newRouteId(), receptionistId: scope.receptionistId, adapterId }),
      );
    },
    async resolveBinding(routeId) {
      const id = parseRouteId(routeId);
      if (id === undefined) return undefined;
      const row = await store.findRouteBinding(id);
      // The row must be the one asked for; anything else is treated as no binding.
      return row === undefined || row.routeId !== id ? undefined : toBinding(row);
    },
  };
}
