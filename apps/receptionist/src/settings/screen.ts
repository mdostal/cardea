// The operator's call screen (s24-points, proposed D125 (4)): one spend limit per call for the screen's model steps
// (points, ask, lookup), separate from the inside notes' `meetings.companion.spend_cents`, so neither eats the
// other's budget. Counted with `noticeCostCents`, an internal estimate, never a price (D8). Raising it is a
// protected change (D41): an API or MCP client only asks.
import { z } from 'zod';

/** The screen's spend per call in cents: default and limits. */
export const SCREEN_SPEND_CENTS = { default: 40, min: 5, max: 300 } as const;

export const screenBlock = z.strictObject({
  spend_cents: z
    .number()
    .int()
    .min(SCREEN_SPEND_CENTS.min)
    .max(SCREEN_SPEND_CENTS.max, {
      error: () =>
        `screen.spend_cents must be a whole number from ${SCREEN_SPEND_CENTS.min} to ${SCREEN_SPEND_CENTS.max}`,
    })
    .optional(),
});

export type ScreenBlock = z.infer<typeof screenBlock>;

export interface ScreenSettings {
  spend_cents: number;
}

/** The screen settings a document holds, each one or its default. */
export function screenOf(document: object): ScreenSettings {
  const stored = (document as { screen?: ScreenBlock }).screen;
  return { spend_cents: stored?.spend_cents ?? SCREEN_SPEND_CENTS.default };
}
