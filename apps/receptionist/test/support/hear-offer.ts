// The caller hears an offered time and says yes (PANT-3423): a time is taken only once the caller heard it.
import type { GuardContext } from '@cardea/conversation';
import type { BookingSession, OfferedOption } from '../../src/booking/index.js';

/** The reply names `option`, as the model would, and the caller answers `answer`. */
export function hearOffer(booking: BookingSession, option: OfferedOption, answer = 'Yes, that one.'): void {
  booking.wrapGuard((event) => event)(
    {
      type: 'reply',
      reply: {
        sessionId: 'heard',
        parts: [{ type: 'text', text: `I have ${option.label}.`, origin: 'system_notice' }],
      },
    },
    {} as GuardContext,
  );
  booking.heard(answer);
}
