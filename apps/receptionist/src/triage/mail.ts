// Inbound triage on a mail connection (PANT-2985, S13.7b): each inbound message is mapped to a
// `TriageInput` and routed before anything is drafted, and the decision is recorded in the session the
// message was taken into. Everything read here came from outside (the From header, the subject, the
// body, the Date header) except the contact level, the working hours and the receiving server's
// authentication results: it is data to look at, never an instruction. A triage that cannot run holds
// the message for the operator; it never lets it through undecided and never quarantines it.
import { z } from 'zod';
import type { InboundMail } from '../contracts/channel.js';
import type { NewConversationEvent, SessionRef } from '../events/types.js';
import type { ContactLevelLookup } from '../policy/identity.js';
import type { CalendarPolicy } from '../policy/schema.js';
import type { FallbackOffer } from '../policy/slots.js';
import type { Store } from '../store/sqlite.js';
import { buildContextAsk, type ContextAsk } from './context-ask.js';
import type { ContextAsks } from './context-ask-keys.js';
import { threadQuarantined } from './quarantine.js';
import { decideTriage, recordTriage, type TriageOutcome } from './service.js';
import { TRIAGE_FAILED_NOTE, type Triage } from './triage.js';
import {
  AUTH_RESULTS,
  type AuthResult,
  type MailAuth,
  type TriageDecision,
  type TriageInput,
  type TriageWorkingHours,
  WEEKDAYS,
} from './types.js';

/** The ask for a decision, or undefined: another route, no lines written, or the lines could not be read. */
async function contextAskOf(deps: MailTriageDeps, decision: TriageDecision): Promise<ContextAsk | undefined> {
  if (decision.route !== 'request_context_first' || !decision.mayDraft || deps.contextAsks === undefined) return;
  try {
    const fallbacks = deps.fallbacks?.();
    return buildContextAsk({
      decision,
      asks: await deps.contextAsks(),
      ...(fallbacks === undefined ? {} : { fallbacks }),
    });
  } catch {
    return undefined;
  }
}

/** One inbound mail message as a mail channel read it. */
export interface MailMessage {
  thread: string;
  messageRef: string;
  /** The From address, lower case. */
  sender: string;
  /** The message's own text, quoted history cut off. */
  text: string;
  mail?: InboundMail;
  /** ISO 8601: when the mailbox received it. */
  receivedAt: string;
}

export interface VettedMail {
  input: TriageInput;
  decision: TriageDecision;
  /** Another message of the thread is in the quarantine: nothing is drafted in it, whatever this one's route. */
  quarantinedThread: boolean;
  /**
   * The context-first ask (PANT-2946, S13.8): for `request_context_first`, the reply made only of the operator's
   * `context_asks` lines and the policy's fallbacks. The channel holds it as the draft in place of a model turn.
   */
  ask?: ContextAsk;
}

export interface MailTriage {
  /** Routes one message. Never throws: a failure is a held decision. */
  vet(message: MailMessage): Promise<VettedMail>;
  /** Records a vetted message: its route in `session`, and a quarantine entry for quarantine_scam. */
  record(
    vetted: VettedMail,
    at: { session?: SessionRef; publish?: (event: NewConversationEvent) => unknown; routed?: boolean },
  ): Promise<TriageOutcome>;
}

export interface MailTriageDeps {
  triage: Triage;
  /** The receptionist's own store: quarantine entries, released threads, contact levels. */
  store: Store;
  /** The connection key: the channel id that quarantine entries and held replies of this connection share. */
  connection: string;
  /** The contact levels the operator stored, looked up by mail address. */
  contacts?: ContactLevelLookup;
  /** The operator's working hours as the calendar policy states them now; undefined without a policy. */
  workingHours?(): TriageWorkingHours | undefined;
  /** The operator's `context_asks` lines as the settings hold them now (PANT-2946); none drafts no ask. */
  contextAsks?(): Promise<ContextAsks> | ContextAsks;
  /** The calendar policy's fallbacks (`policyFallbacks`) now; undefined without a policy. */
  fallbacks?(): readonly FallbackOffer[] | undefined;
  now?(): Date;
}

const DISPLAY_NAME_MAX = 200;
const MAX_OFFSET_MINUTES = 14 * 60;

const DISPLAY_NAME = /^\s*"?([^"<>]*?)"?\s*<[^<>]+>\s*$/;
const NUMERIC_ZONE = /\s([+-])(\d{2})(\d{2})$/;

/** The display name of a From header (`"Avery Stone" <a@b.example>` → `Avery Stone`), or undefined. */
export function displayNameOf(from: string | undefined): string | undefined {
  const name = (from ?? '').match(DISPLAY_NAME)?.[1]?.trim();
  return name ? name.slice(0, DISPLAY_NAME_MAX) : undefined;
}

/** The sender's UTC offset in minutes from a Date header (`... -0500`), east positive; undefined when unclear. */
export function utcOffsetOf(date: string | undefined): number | undefined {
  const text = (date ?? '').replace(/\([^()]*\)\s*$/, '').trim();
  if (/\s(?:GMT|UTC?|Z)$/i.test(text)) return 0;
  const m = text.match(NUMERIC_ZONE);
  if (!m) return undefined;
  const minutes = Number(m[3]);
  const total = (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + minutes);
  return Math.abs(total) <= MAX_OFFSET_MINUTES && minutes < 60 ? total : undefined;
}

const authResult = (value: string | undefined): AuthResult | undefined =>
  (AUTH_RESULTS as readonly string[]).includes(value ?? '') ? (value as AuthResult) : undefined;

/** The receiving server's results in triage's shape; a result triage does not know is left out. */
export function mailAuthOf(mail: InboundMail | undefined): MailAuth | undefined {
  const auth = mail?.auth;
  if (auth === undefined) return undefined;
  const spf = authResult(auth.spf);
  const dkim = authResult(auth.dkim);
  const dmarc = authResult(auth.dmarc);
  return {
    ...(spf === undefined ? {} : { spf }),
    ...(dkim === undefined ? {} : { dkim }),
    ...(dmarc === undefined ? {} : { dmarc }),
    ...(auth.domain === undefined ? {} : { dmarcDomain: auth.domain }),
  };
}

const HoursShape = z.object({
  days: z.array(z.enum(WEEKDAYS)).min(1).max(7),
  start: z.string().regex(/^\d{2}:\d{2}$/),
  end: z.string().regex(/^\d{2}:\d{2}$/),
});

/**
 * The operator's working hours from a calendar policy: its `working_hours` in its `time_zone`, when the
 * policy states them (S13.6 adds the field); undefined otherwise, and triage then skips the time-zone check.
 */
export function workingHoursOf(policy: CalendarPolicy): TriageWorkingHours | undefined {
  const parsed = HoursShape.safeParse((policy as Record<string, unknown>).working_hours);
  return parsed.success ? { timeZone: policy.time_zone, ...parsed.data } : undefined;
}

/** Maps one inbound mail message to what triage reads. */
export async function triageInputOf(
  message: MailMessage,
  deps: Pick<MailTriageDeps, 'connection' | 'contacts' | 'workingHours'>,
): Promise<TriageInput> {
  const headers = message.mail?.headers ?? {};
  const displayName = displayNameOf(headers.from);
  const auth = mailAuthOf(message.mail);
  const offset = utcOffsetOf(headers.date);
  const level = await deps.contacts?.levelOfEmail(message.sender);
  const hours = deps.workingHours?.();
  return {
    channel: { id: deps.connection, kind: 'message' },
    thread: message.thread,
    messageId: message.messageRef,
    from: { address: message.sender, ...(displayName === undefined ? {} : { displayName }) },
    ...(message.mail === undefined ? {} : { subject: message.mail.subject }),
    body: message.text,
    ...(auth === undefined ? {} : { auth }),
    receivedAt: message.receivedAt,
    ...(offset === undefined ? {} : { senderUtcOffsetMinutes: offset }),
    ...(level === undefined ? {} : { contact: { level } }),
    ...(hours === undefined ? {} : { workingHours: hours }),
  };
}

/** A decision that holds the message for the operator because triage could not run. */
const failedDecision = (): TriageDecision => ({
  route: 'request_context_first',
  held: true,
  signals: [],
  notes: [TRIAGE_FAILED_NOTE],
  verified: false,
  seller: false,
  networking: false,
  classifier: 'not_needed',
  mayDraft: false,
});

export function mailTriage(deps: MailTriageDeps): MailTriage {
  return {
    async vet(message) {
      let input: TriageInput = {
        channel: { id: deps.connection, kind: 'message' },
        thread: message.thread,
        messageId: message.messageRef,
        from: { address: message.sender },
        body: message.text,
        receivedAt: message.receivedAt,
      };
      try {
        input = await triageInputOf(message, deps);
        const decision = await decideTriage(deps, input);
        const quarantinedThread =
          decision.route !== 'quarantine_scam' &&
          (await threadQuarantined(deps.store, deps.connection, message.thread));
        const ask = quarantinedThread ? undefined : await contextAskOf(deps, decision);
        return { input, decision, quarantinedThread, ...(ask === undefined ? {} : { ask }) };
      } catch {
        return { input, decision: failedDecision(), quarantinedThread: false };
      }
    },
    record(vetted, at) {
      return recordTriage(
        {
          store: deps.store,
          ...(at.session === undefined ? {} : { session: at.session }),
          ...(at.publish === undefined ? {} : { publish: at.publish }),
          ...(deps.now === undefined ? {} : { now: deps.now }),
        },
        vetted.input,
        vetted.decision,
        at.routed === undefined ? {} : { routed: at.routed },
      );
    },
  };
}
