// Points a receptionist's number at Cardea (s1-wizard-e2e, D45): the route binding of its phone
// channel, and the number's voice webhook set to `<public address>/hooks/<route id>/voice`. The
// setup wizard does it once the number exists and `cardea start` does it again on every start, so a
// public address that changed (a quick tunnel's does, on each start) is followed. Binding the same
// address again changes nothing at the carrier.
//
// Nothing here logs or returns the number or the address.
import { PHONE_TWILIO_ID } from '../adapters/channel/phone-twilio/adapter.js';
import { PHONE_ROUTES } from '../adapters/channel/phone-twilio/handlers.js';
import type { NumbersAdapter } from '../contracts/numbers.js';
import type { RouteBindings } from '../public/binding.js';
import { publicRoutePath } from '../public/route-grammar.js';

export interface BindPhoneDeps {
  bindings: Pick<RouteBindings, 'bindRoute'>;
  /** The receptionist's numbers adapter. */
  numbers: Pick<NumbersAdapter, 'bind' | 'channelId'>;
}

/** The voice webhook address of one route id under one public address. */
export function voiceWebhookUrl(publicBaseUrl: string, routeId: string): string {
  return `${publicBaseUrl.replace(/\/+$/, '')}${publicRoutePath('http', routeId, PHONE_ROUTES.voice)}`;
}

/** Binds the route of one receptionist's phone channel and its number's webhook; returns the webhook address. */
export async function bindPhoneNumber(
  deps: BindPhoneDeps,
  input: { receptionistId: string; numberId: string; publicBaseUrl: string },
): Promise<string> {
  const binding = await deps.bindings.bindRoute(
    { receptionistId: input.receptionistId },
    deps.numbers.channelId ?? PHONE_TWILIO_ID,
  );
  const voiceUrl = voiceWebhookUrl(input.publicBaseUrl, binding.routeId);
  await deps.numbers.bind(input.numberId, { voiceUrl });
  return voiceUrl;
}
