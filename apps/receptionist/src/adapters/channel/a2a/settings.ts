// Settings of `channel.a2a` (c4-a2a-exposure, channels plan 4.6): the two things the agent card says
// about the receptionist. Anyone who has the card's address can read them, so they are the operator's
// own words for the public and nothing is ever filled in from elsewhere.
import { z } from 'zod';

export const A2A_CHANNEL_ID = 'channel.a2a';

/** The name on the card when the operator gave none. It names nobody. */
export const DEFAULT_CARD_NAME = 'Receptionist';
/** The description on the card when the operator gave none. */
export const DEFAULT_CARD_DESCRIPTION = 'Takes messages and passes them on.';

/** One line: no control characters, which a card has no use for. */
const line = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((text) => !/\p{Cc}/u.test(text), 'one line of plain text');

export const A2aSettingsSchema = z.strictObject({
  name: line(80).default(DEFAULT_CARD_NAME),
  description: line(240).default(DEFAULT_CARD_DESCRIPTION),
});

export type A2aSettings = z.infer<typeof A2aSettingsSchema>;
