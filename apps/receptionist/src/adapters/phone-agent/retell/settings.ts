// What `phone_agent.retell` is and says about itself (s28-phone-agent, proposed D139): the service, its settings,
// and what the operator reads before a key is asked for.
//
// The service is Retell AI. Its API reference was read on 2026-12-27 (docs.retellai.com): create-retell-llm,
// create-agent, update-retell-llm, update-agent, update-phone-number, get-call, delete-agent, delete-retell-llm,
// list-voices, list-phone-numbers, and the secure webhook page. What the adapter relies on is noted where it is used.
import { z } from 'zod';
import type { PhoneAgentFacts, PhoneAgentPrice } from '../../../contracts/phone-agent.js';

export const RETELL_ID = 'phone_agent.retell';
export const RETELL_API_KEY = 'API_KEY';
export const RETELL_DEFAULT_BASE_URL = 'https://api.retellai.com';
export const RETELL_SIGN_UP_URL = 'https://dashboard.retellai.com';

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

/** https always; plain http only to this machine, for a stand-in server under test. */
export function usableBaseUrl(value: string): boolean {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') return false;
  return url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK.has(url.hostname));
}

const E164 = /^\+[1-9]\d{6,14}$/;

export const RetellSettingsSchema = z.strictObject({
  /** Where the API is. Only changed for a stand-in server on this machine. */
  base_url: z.string().refine(usableBaseUrl, 'must be an https address').default(RETELL_DEFAULT_BASE_URL),
  /** A voice from the account's list; absent: the service's default. */
  voice_id: z
    .string()
    .min(1)
    .max(120)
    .regex(/^[A-Za-z0-9._:-]+$/)
    .optional(),
  /** A number already in the account, in E.164. Cardea never buys one. */
  number: z.string().regex(E164, 'must be a number in E.164, like +17205550167').optional(),
  max_call_minutes: z.number().int().min(1).max(60).default(10),
  retention_days: z.number().int().min(1).max(365).default(30),
});
export type RetellSettings = z.infer<typeof RetellSettingsSchema>;

/** By the service's own pricing example, without its number (read 2026-12-27). */
export const RETELL_PRICE: PhoneAgentPrice = Object.freeze({
  centsPerMinute: 10.5,
  source: 'retellai.com/pricing example, without the number',
});

export const RETELL_SETUP = [
  'This way of answering asks a company, Retell AI, to answer a number you already have there with its own voice agent. Nothing speaks on this machine for these calls.',
  "Cardea writes the agent's instructions from the receptionist's public facts only, answers its three questions during a call (open times, asking for a time, taking a message), and keeps the call, its notes and any message once it ends.",
  'A third party hears every call and keeps a transcript for the days set in retention_days. Every call opens by saying it is recorded.',
  "Cardea's safety monitor cannot step in on these calls: it cannot end, hand over or restart them while they run.",
  `The company charges for each minute; by its own example about ${RETELL_PRICE.centsPerMinute} US cents a minute, plus the number. Cardea has no part in that bill. max_call_minutes limits one call.`,
  'You need an account there with a number in it. From its dashboard, copy an API key that has the webhook badge: Cardea checks every request with it.',
  'Cardea must be running with its public address, so the agent can reach it.',
].join('\n');

/** What the page that offers this agent beside Cardea's own answering says about it (PANT-3646). */
export const RETELL_FACTS: PhoneAgentFacts = Object.freeze({
  price: RETELL_PRICE,
  audioGoesTo: 'Retell AI hears every call and keeps its transcript.',
  better: 'Its voice agent answers quickly and needs nothing running on this computer while a call goes on.',
  worse:
    "It knows only the receptionist's public facts, Cardea's safety check cannot step in while it runs the call, and Retell AI records it.",
  signUpUrl: RETELL_SIGN_UP_URL,
});
