// The strict settings of `channel.phone-twilio` (s1-phone-twilio). No number to forward to lives
// here: forward targets are the screening settings', read through the `ForwardTargetResolver`.
import { z } from 'zod';

/** Calls one receptionist takes at once unless the operator says otherwise; the next one hears busy. */
export const DEFAULT_MAX_CONCURRENT_CALLS = 3;

export const PhoneTwilioSettingsSchema = z.strictObject({
  /** The receptionist's own number, shown to the operator when a call is forwarded. */
  numberE164: z
    .string()
    .regex(/^\+[1-9]\d{1,14}$/, 'numberE164 must be a number in E.164 form')
    .optional(),
  maxConcurrentCalls: z.number().int().min(1).max(20).default(DEFAULT_MAX_CONCURRENT_CALLS),
  /**
   * Ask the operator to press a key before a forwarded call is connected. Off, a forward is a plain
   * dial with a timeout, and an answering voicemail counts as reached.
   */
  whisperAccept: z.boolean().default(true),
});

export type PhoneTwilioSettings = z.infer<typeof PhoneTwilioSettingsSchema>;
