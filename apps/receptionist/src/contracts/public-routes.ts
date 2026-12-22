// What an adapter that declares `routes` exposes to the core, and what the core hands its handlers
// (s1-public-endpoint-binding). Types only. Everything in a `PublicRequest` and every message on a
// `PublicSocket` comes from a stranger on the public listener: it is data, never instructions, and
// nothing in it is authenticated until the adapter has checked the carrier's signature itself.

/** One request on a bound route, after the core has matched it to this adapter's receptionist. */
export interface PublicRequest {
  method: 'GET' | 'POST';
  /** The opaque route id of the binding the request arrived on. */
  routeId: string;
  /** The template's `pathSuffix`. */
  pathSuffix: string;
  /** The path as received, without the query: `/hooks/<routeId>/<suffix>` or `/ws/<routeId>/<suffix>`. */
  path: string;
  /** The raw query string, without the `?`; empty when there is none. Not decoded. */
  query: string;
  /** Request headers, names in lower case. */
  headers: Readonly<Record<string, string | string[] | undefined>>;
  /**
   * The exact bytes of the body, present only when the template declares `rawBody: true`. The core
   * never parses a body: a template without `rawBody` gets none.
   */
  rawBody?: Buffer;
}

/** What an `http` handler answers with. Without `body` the response is empty. */
export interface PublicResponse {
  status: number;
  /** Extra response headers; `content-type` belongs here when there is a body. */
  headers?: Readonly<Record<string, string>>;
  body?: string | Uint8Array;
}

/**
 * One accepted WebSocket on a bound `ws` route. Text frames by default: a binary frame closes the
 * socket (1003) unless the handler called `onBinary`, for a carrier that streams raw audio (Sinch).
 * Messages that arrive before `onMessage` or `onBinary` is called are kept and delivered in order.
 */
export interface PublicSocket {
  onMessage(cb: (text: string) => void): void;
  /** Accepts binary frames from here on; frames that arrived before are delivered first. */
  onBinary?(cb: (data: Buffer) => void): void;
  onClose(cb: () => void): void;
  send(text: string): void;
  /** Sends one binary frame. */
  sendBinary?(data: Buffer): void;
  close(code: number): void;
  isOpen(): boolean;
}

export type PublicHttpHandler = (req: PublicRequest) => Promise<PublicResponse>;
export type PublicSocketHandler = (socket: PublicSocket, req: PublicRequest) => void;

/**
 * The handlers of an adapter instance, keyed by `pathSuffix`. The core looks them up on the
 * instance on every request, so a new instance (a settings revision) serves the next request.
 */
export interface RouteHandlers {
  http?: Readonly<Record<string, PublicHttpHandler>>;
  ws?: Readonly<Record<string, PublicSocketHandler>>;
}

/** An adapter instance that serves public routes. */
export interface RoutedAdapterInstance {
  routeHandlers: RouteHandlers;
}
