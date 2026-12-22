import type { PublicRequest, PublicSocket } from '../../../contracts/public-routes.js';

/**
 * A carrier that speaks Twilio's call language (TwiML, `<Connect><Stream>`) on Plivo's desk
 * (PANT-3023, PANT-3024). It differs from Twilio in how it signs, names its calls and frames its stream.
 */
export interface Dialect {
  /** The audio format the stream carries, as the wizard stores it. */
  codec: string;
  /** The callback's form when the carrier's signature on it holds; otherwise undefined. */
  form(req: PublicRequest, base: string, key: string | undefined): URLSearchParams | undefined;
  /** What the carrier's call ids look like. */
  callId: RegExp;
  /** The `<Connect><Stream>` of one call; `url` is escaped already, `ticket` is the call's own secret. */
  stream(url: string, ticket: string): string;
  /**
   * The ticket of the waiting call a media socket claims, once the carrier's handshake holds. `url` is
   * the socket's public wss address with its query.
   */
  ticket(req: PublicRequest, url: string, key: string | undefined): string | undefined;
  /** Adapts the carrier's frames to the desk's own (Plivo's) for one call. */
  socket(socket: PublicSocket, callId: string, ticket: string): PublicSocket;
}
