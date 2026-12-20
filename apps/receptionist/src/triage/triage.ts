// Inbound triage (PANT-2942, S13.7): finds the vetting signals of one message and routes it. Rules run
// first; the domain age comes from a `DomainLookup` adapter (a failed lookup holds, never quarantines);
// at most one classification call may add caution signals; `decideRoute` picks the route in code.
import type { LlmAdapter } from '@cardea/conversation';
import type { DomainAge, DomainLookup } from '../contracts/domain-lookup.js';
import { type Classification, classify } from './classify.js';
import { decideRoute } from './route.js';
import {
  asksForHarvest,
  authFailed,
  byRules,
  claimsCompanyRole,
  domainAgeDays,
  domainOf,
  isFreeMail,
  isOffer,
  missingCompensation,
  missingScope,
  registrableDomain,
  rolesDiffer,
  soundsLikeAgency,
  soundsLikeNetworking,
  soundsLikeSeller,
  subjectAndBodyRoles,
  timeZoneConflict,
  verifiedSender,
  weakAuth,
  YOUNG_DOMAIN_DAYS,
} from './signals.js';
import type { ClassifierUse, FoundSignal, HeldWhy, TriageDecision, TriageInput } from './types.js';

export interface TriageDeps {
  domains: DomainLookup;
  /** The model for the one classification call; absent means rules only. */
  llm?: LlmAdapter;
  /** More free-mail domains on top of `FREE_MAIL_DOMAINS`. */
  freeMailDomains?: readonly string[];
  classifyTimeoutMs?: number;
}

export interface TriageOptions {
  /** The operator released this thread from quarantine (`quarantine.release`). */
  released?: boolean;
}

export interface Triage {
  triage(input: TriageInput, opts?: TriageOptions): Promise<TriageDecision>;
}

export const HELD_LOOKUP_NOTE = 'The sender domain could not be checked; held for the operator, not quarantined.';
export const RELEASED_NOTE = 'The operator released this thread from quarantine.';
/** Why a message is held when triage itself could not run (PANT-2985). */
export const TRIAGE_FAILED_NOTE = 'Triage could not check this message; held for the operator, not quarantined.';

/** The id of the note a held decision carries. */
export const heldWhyOf = (notes: readonly string[]): HeldWhy =>
  notes.includes(TRIAGE_FAILED_NOTE) ? 'triage_failed' : 'lookup_failed';

export function createTriage(deps: TriageDeps): Triage {
  return {
    async triage(input, opts = {}) {
      const signals: FoundSignal[] = [];
      const notes: string[] = [];
      const add = (s: FoundSignal) => {
        if (!signals.some((x) => x.signal === s.signal)) signals.push(s);
      };
      const verified = verifiedSender(input);
      const fromDomain = domainOf(input.from.address);
      const freeMail = isFreeMail(fromDomain, deps.freeMailDomains);
      let held = false;

      // Scam signals (G28): impersonation, fraud domain, harvesting.
      if (!verified && claimsCompanyRole(input)) {
        if (freeMail) add(byRules('impersonation', 'A free-mail sender claims a role at a company.'));
        else if (input.auth?.dmarc === 'fail')
          add(byRules('impersonation', 'A sender claims a company role and DMARC failed for the From domain.'));
      }
      if (asksForHarvest(input)) {
        add(byRules('harvesting', 'Asks for credentials, identity documents, bank details or money up front.'));
      }
      if (!verified && !freeMail && fromDomain !== '') {
        let age: DomainAge;
        try {
          age = await deps.domains.registered(registrableDomain(fromDomain));
        } catch {
          age = { kind: 'failed', reason: 'unreachable' };
        }
        const days = domainAgeDays(age, input.receivedAt);
        if (days === undefined) {
          held = true;
          notes.push(HELD_LOOKUP_NOTE);
        } else if (days < YOUNG_DOMAIN_DAYS) {
          if (weakAuth(input.auth)) {
            add(
              byRules('fraud_domain', `The sender domain is ${days} days old and its mail does not pass SPF or DMARC.`),
            );
          } else add(byRules('young_domain', `The sender domain is ${days} days old.`));
        }
      }
      if (authFailed(input.auth) && !signals.some((s) => s.signal === 'impersonation')) {
        add(byRules('auth_failed', 'SPF or DMARC failed for the From domain.'));
      }

      // Context and deflect signals.
      if (soundsLikeSeller(input)) add(byRules('seller', 'Reads like a sales pitch.'));
      if (soundsLikeAgency(input)) add(byRules('agency', 'Recruits for a client.'));
      // Rules only: the model may add caution, never the softer networking path (PANT-2996).
      if (soundsLikeNetworking(input)) add(byRules('networking', 'Asks to network or swap referrals, not to sell.'));
      const roles = subjectAndBodyRoles(input);
      if (rolesDiffer(roles.subject, roles.body)) {
        add(byRules('role_mismatch', 'The subject and the body name roles of different seniority.'));
      }
      if (timeZoneConflict(input)) {
        add(byRules('time_zone_conflict', "The sender's working day barely overlaps the operator's hours."));
      }

      const scam = signals.some((s) => ['impersonation', 'fraud_domain', 'harvesting'].includes(s.signal));
      const offer = isOffer(input);
      let classifier: ClassifierUse = 'not_needed';
      let classified: Classification | undefined;
      if (!scam && (offer || roles.subject !== 'none' || roles.body !== 'none')) {
        if (!deps.llm) classifier = 'unavailable';
        else {
          classified = await classify(deps.llm, input, deps.classifyTimeoutMs);
          classifier = classified ? 'used' : 'failed';
        }
      }
      if (classified) {
        // The model fills in only what the rules could not tell; it never removes a signal.
        const subject = roles.subject !== 'none' ? roles.subject : classified.subject_role;
        const body = roles.body !== 'none' ? roles.body : classified.body_role;
        const by = 'classifier' as const;
        if (rolesDiffer(subject, body)) {
          add({ signal: 'role_mismatch', by, note: 'The subject and the body name roles of different seniority.' });
        }
        if (classified.sender_kind === 'agency') add({ signal: 'agency', by, note: 'Recruits for a client.' });
        if (classified.sender_kind === 'seller') add({ signal: 'seller', by, note: 'Reads like a sales pitch.' });
      }
      const aboutWork =
        offer ||
        (classified !== undefined &&
          (classified.sender_kind === 'direct_hirer' || classified.sender_kind === 'agency') &&
          (classified.subject_role !== 'none' || classified.body_role !== 'none'));
      if (aboutWork && !scam) {
        if (missingCompensation(input)) add(byRules('missing_compensation', 'Names no pay, rate or budget.'));
        if (missingScope(input)) add(byRules('missing_scope', 'Says little about the work itself.'));
      }

      const released = opts.released === true;
      if (released) notes.push(RELEASED_NOTE);
      const route = decideRoute({ signals, verified, held, released });
      const quarantined = route === 'quarantine_scam';
      const networking = route === 'rolodex_or_deflect' && signals.some((s) => s.signal === 'networking');
      return {
        route,
        held: held && !quarantined,
        signals,
        notes,
        verified,
        seller: route === 'rolodex_or_deflect' && !networking && signals.some((s) => s.signal === 'seller'),
        networking,
        classifier,
        mayDraft: !quarantined && !(held && !quarantined),
      };
    },
  };
}
