// The bots one receptionist has in meetings, and what the service sends about them (J3.102, J3.103).
// Several meetings of a receptionist share one public route, so they share this: an event goes to the
// meeting whose bot it names, and one that names any other bot is refused.
import type { Secret } from '@cardea/conversation';
import { z } from 'zod';
import type { PublicRequest, PublicResponse } from '../../../contracts/public-routes.js';
import { FRESH_MS, signedBy } from './signature.js';

const EventSchema = z.object({
  event: z.string(),
  data: z.object({ bot: z.object({ id: z.string() }), data: z.unknown() }),
});

/** One signed event about a bot of this receptionist. `data` is still the service's own text. */
export interface BotEvent {
  event: string;
  data: unknown;
}

export interface HostedBots {
  /** Hands this bot's events to `take` until the returned function is called. */
  add(botId: string, take: (event: BotEvent) => void): () => void;
  /** Answers one request of the service's event route. */
  receive(req: PublicRequest, secret: Secret, now: number): PublicResponse;
}

const TAKEN: PublicResponse = Object.freeze({ status: 204 });
const REFUSED: PublicResponse = Object.freeze({ status: 401 });
const NOT_OURS: PublicResponse = Object.freeze({ status: 404 });
/** So many bots that left are remembered, so that their last events are not sent again and again. */
const LEFT_MAX = 100;

export function createHostedBots(): HostedBots {
  const bots = new Map<string, (event: BotEvent) => void>();
  const left = new Set<string>();
  /** The ids of the requests taken, with when they can be forgotten: a later copy is too old. */
  const seen = new Map<string, number>();

  return {
    add(botId, take) {
      bots.set(botId, take);
      return () => {
        if (bots.get(botId) !== take) return;
        bots.delete(botId);
        left.add(botId);
        if (left.size > LEFT_MAX) left.delete(left.values().next().value as string);
      };
    },
    receive(req, secret, now) {
      const body = req.rawBody ?? Buffer.alloc(0);
      const id = signedBy(secret, { headers: req.headers, body }, now);
      if (id === undefined) return REFUSED;
      for (const [old, until] of seen) if (until < now) seen.delete(old);
      if (seen.has(id)) return TAKEN;
      let sent: unknown;
      try {
        sent = JSON.parse(body.toString('utf8'));
      } catch {
        return NOT_OURS;
      }
      const parsed = EventSchema.safeParse(sent);
      if (!parsed.success) return NOT_OURS;
      const { event, data } = parsed.data;
      const take = bots.get(data.bot.id);
      if (take === undefined && !left.has(data.bot.id)) return NOT_OURS;
      seen.set(id, now + 2 * FRESH_MS);
      take?.({ event, data: data.data });
      return TAKEN;
    },
  };
}
