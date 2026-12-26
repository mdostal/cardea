// Setup validation for `booking.calendly` event types (d4-booking-calendly, D4.21).
//
// Required questions that Cardea cannot answer, and event types with a payment, are refused in
// setup with a fixed, safe reason — never on a live call, and never echoing untrusted provider text.
import { z } from 'zod';
import type { BookingEventType } from '../../../contracts/booking.js';

export const CalendlyCustomQuestionSchema = z.object({
  name: z.string().optional(),
  type: z.string().optional(),
  enabled: z.boolean().optional(),
  required: z.boolean().optional(),
});

export const CalendlyRawEventTypeSchema = z.object({
  uri: z.string().min(1),
  name: z.string(),
  slug: z.string().min(1),
  duration: z.number().int().positive(),
  active: z.boolean().optional(),
  scheduling_url: z.string().optional(),
  custom_questions: z.array(CalendlyCustomQuestionSchema).optional(),
  payment: z.unknown().optional(),
  requires_payment: z.boolean().optional(),
});
export type CalendlyRawEventType = z.infer<typeof CalendlyRawEventTypeSchema>;

export type EventTypeSetupCheck = { ok: true; eventType: BookingEventType } | { ok: false; reason: string };

export const PAYMENT_REFUSAL_REASON = 'This event type requires a payment, which Cardea cannot collect on a call.';
export const REQUIRED_QUESTION_REFUSAL_REASON =
  'This event type has a required question that Cardea cannot answer on a call.';

function hasPayment(raw: CalendlyRawEventType): boolean {
  if (raw.requires_payment === true) return true;
  if (raw.payment !== undefined && raw.payment !== null && raw.payment !== false) return true;
  return false;
}

function hasRequiredQuestion(raw: CalendlyRawEventType): boolean {
  if (!raw.custom_questions) return false;
  return raw.custom_questions.some((q) => q.required === true && q.enabled !== false);
}

/** Validates a raw Calendly event type for use during setup. */
export function validateCalendlyEventType(raw: CalendlyRawEventType): EventTypeSetupCheck {
  if (hasPayment(raw)) {
    return { ok: false, reason: PAYMENT_REFUSAL_REASON };
  }
  if (hasRequiredQuestion(raw)) {
    return { ok: false, reason: REQUIRED_QUESTION_REFUSAL_REASON };
  }
  return {
    ok: true,
    eventType: {
      id: raw.uri,
      slug: raw.slug,
      title: raw.name,
      lengthMinutes: raw.duration,
      requiresEmail: true,
    },
  };
}
