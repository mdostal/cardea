// What `phone_agent.plivo` is and says about itself (PANT-3647, s28-phone-agent): the service, its settings, and
// what the operator reads before a key is asked for.
//
// The service is Plivo's Agents API (plivo-agent-docs.mintlify.app, api/agents, api/node-types and api/runs, read on
// 2026-12-27, and the plivo-cx-agents skill in github.com/plivo/plivo-cli). It works only for main accounts in
// Plivo's US data region; subaccounts and India-region accounts get 403.
import { z } from 'zod';
import type { PhoneAgentPrice } from '../../../contracts/phone-agent.js';

export const PLIVO_AGENT_ID = 'phone_agent.plivo';
/** The same two names `numbers.plivo` uses, so the operator recognises them. */
export const PLIVO_AUTH_ID = 'AUTH_ID';
export const PLIVO_AUTH_TOKEN = 'AUTH_TOKEN';
/**
 * Made by Cardea, never typed by anyone: the one secret this receptionist's agent sends with each request, as
 * `Authorization: Bearer <key>`. Plivo signs nothing an agent sends, so this is how Cardea knows the request is its
 * own agent's.
 */
export const PLIVO_ACTIONS_KEY = 'ACTIONS_KEY';
export const PLIVO_DEFAULT_BASE_URL = 'https://api.plivo.com';
export const PLIVO_BUILDER_URL = 'https://cx.plivo.com/agent/builder';

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

/** https always; plain http only to this machine, for a stand-in server under test. */
export function usableBaseUrl(value: string): boolean {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') return false;
  return url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK.has(url.hostname));
}

const E164 = /^\+[1-9]\d{6,14}$/;

export const PlivoAgentSettingsSchema = z.strictObject({
  /** Where the API is. Only changed for a stand-in server on this machine. */
  base_url: z.string().refine(usableBaseUrl, 'must be an https address').default(PLIVO_DEFAULT_BASE_URL),
  /** A number already in the account, in E.164. Cardea never buys one. */
  number: z.string().regex(E164, 'must be a number in E.164, like +15551234567').optional(),
  max_call_minutes: z.number().int().min(1).max(60).default(10),
  retention_days: z.number().int().min(1).max(365).default(30),
});
export type PlivoAgentSettings = z.infer<typeof PlivoAgentSettingsSchema>;

/** plivo.com/pricing, read 2026-12-27: the voice AI agent at $0.050 a minute plus an inbound local call at $0.0055. */
export const PLIVO_AGENT_PRICE: PhoneAgentPrice = Object.freeze({
  centsPerMinute: 5.55,
  source: 'plivo.com/pricing: voice AI agent plus an inbound local US call, without the number',
});

export const PLIVO_AGENT_SETUP = [
  'This way of answering asks a company, Plivo, to answer a number you already have there with an agent it runs. Nothing speaks on this machine for these calls.',
  "Cardea writes the agent's instructions from the receptionist's public facts only, answers its three questions during a call (open times, asking for a time, taking a message), and keeps the call, its notes and any message once it ends.",
  'A third party hears every call and keeps its record. Every call opens by saying it is recorded.',
  "Cardea's safety monitor cannot step in on these calls: it cannot end, hand over or restart them while they run.",
  `The company charges for each minute; by its own price list about ${PLIVO_AGENT_PRICE.centsPerMinute} US cents a minute for a call to a US number, plus the number. Cardea has no part in that bill. max_call_minutes goes into the agent's instructions: Plivo has no setting for the longest call that Cardea knows of.`,
  "Plivo's Agents API works only for a main account in Plivo's US region, with AI agents turned on. A subaccount, or an account in the India region, cannot use it.",
  'You need an account there with a number in it. Copy the Auth ID and Auth Token from the overview page of the console.',
  "Plivo's voice is set in Plivo's agent builder; Cardea does not choose it.",
  `If Cardea cannot put the agent on your number itself, it says so: then open ${PLIVO_BUILDER_URL}/<agent id>, the Phone Numbers tab, and pick the number there.`,
  'Cardea must be running with its public address, so the agent can reach it.',
].join('\n');
