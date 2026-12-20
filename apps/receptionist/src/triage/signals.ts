// Vetting signals found by rules in code (PANT-2942, S13.7). Each check reads the message as data and
// returns fixed words; no text of the message is copied into a signal or a note.
import type { DomainAge } from '../contracts/domain-lookup.js';
import type { FoundSignal, MailAuth, TriageInput, TriageWorkingHours, Weekday } from './types.js';

/** Free-mail providers: an address there says nothing about a company. Operators may add more. */
export const FREE_MAIL_DOMAINS: readonly string[] = Object.freeze([
  'gmail.com',
  'googlemail.com',
  'yahoo.com',
  'ymail.com',
  'outlook.com',
  'hotmail.com',
  'live.com',
  'msn.com',
  'aol.com',
  'icloud.com',
  'me.com',
  'mac.com',
  'proton.me',
  'protonmail.com',
  'gmx.com',
  'gmx.net',
  'mail.com',
  'yandex.com',
  'yandex.ru',
  'zoho.com',
  'tutanota.com',
  'fastmail.com',
  'qq.com',
  '163.com',
]);

/** A domain younger than this many days is young; with failed or missing SPF/DMARC it is a fraud domain. */
export const YOUNG_DOMAIN_DAYS = 30;

/** The least overlap, in minutes, between the sender's assumed day (09:00-17:00) and the operator's hours. */
export const MIN_OVERLAP_MINUTES = 60;

const SENDER_DAY = { start: 9 * 60, end: 17 * 60 };

/** The address's domain, lower case, or '' when there is none. */
export function domainOf(address: string): string {
  const at = address.lastIndexOf('@');
  return at < 0
    ? ''
    : address
        .slice(at + 1)
        .trim()
        .toLowerCase()
        .replace(/[.>]+$/, '');
}

const TWO_PART_SUFFIXES = new Set([
  'co.uk',
  'org.uk',
  'ac.uk',
  'gov.uk',
  'com.au',
  'net.au',
  'org.au',
  'co.nz',
  'co.jp',
  'co.in',
  'com.br',
  'com.mx',
  'co.za',
  'com.sg',
  'com.cn',
]);

/** The registrable part of a domain (`mail.northbridge.example` → `northbridge.example`), approximately. */
export function registrableDomain(domain: string): string {
  const labels = domain.toLowerCase().split('.').filter(Boolean);
  if (labels.length <= 2) return labels.join('.');
  const lastTwo = labels.slice(-2).join('.');
  return TWO_PART_SUFFIXES.has(lastTwo) ? labels.slice(-3).join('.') : lastTwo;
}

export function isFreeMail(domain: string, extra: readonly string[] = []): boolean {
  const d = domain.toLowerCase();
  return FREE_MAIL_DOMAINS.includes(d) || extra.some((x) => x.toLowerCase() === d);
}

/** DMARC counts as passed only for the From domain itself (G12). */
export function dmarcPassed(auth: MailAuth | undefined, fromDomain: string): boolean {
  if (auth?.dmarc !== 'pass') return false;
  if (auth.dmarcDomain === undefined) return true;
  const checked = auth.dmarcDomain.toLowerCase();
  return checked === fromDomain || registrableDomain(checked) === registrableDomain(fromDomain);
}

const bad = (r: string | undefined) => r === 'fail' || r === 'softfail' || r === 'permerror';

/** G12: a mail identity is verified only when DMARC passes for the From domain and the address is a stored contact. */
export function verifiedSender(input: TriageInput): boolean {
  return input.contact !== undefined && dmarcPassed(input.auth, domainOf(input.from.address));
}

// --- Role claims -------------------------------------------------------------------------------

const ROLE_TITLE =
  /\b(?:managing\s+partner|general\s+partner|senior\s+partner|partner|managing\s+director|executive\s+director|director|chief\s+\w+\s+officer|ceo|cto|cfo|coo|cio|co-?founder|founder|president|vice\s+president|vp|head\s+of\s+[a-z]+|(?:senior\s+)?(?:technical\s+)?recruiter|talent\s+(?:acquisition|partner|lead)|hiring\s+manager|hr\s+(?:manager|director|lead))\b/i;
const ORG_SUFFIX =
  /\b(?:partners|capital|ventures|group|holdings|consulting|consultants|labs|technologies|solutions|systems|associates|advisors|advisory|inc|llc|ltd|limited|gmbh|corp|corporation|plc)\b\.?/i;
const ROLE_AT_ORG = new RegExp(
  `${ROLE_TITLE.source}[^\\n]{0,8}?(?:\\bat\\b|@|,|\\||-|–|\\bof\\b)\\s*[A-Z][\\w&.-]*`,
  'i',
);

/** True when the display name, a signature line or the body says the sender holds a role at a company. */
export function claimsCompanyRole(input: TriageInput): boolean {
  const name = input.from.displayName ?? '';
  if (ROLE_TITLE.test(name) || ORG_SUFFIX.test(name) || /\s(?:\||@|at)\s+[A-Z]/.test(name)) return true;
  const body = input.body.slice(0, 8000);
  // A signature: a short line with a title, or a title line next to a company line.
  const lines = body.split(/\r?\n/).map((l) => l.trim());
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    if (line.length === 0) continue;
    if (/\bI(?:'m| am)\b/i.test(line) && ROLE_AT_ORG.test(line)) return true;
    if (line.length > 80) continue;
    if (ROLE_AT_ORG.test(line) && ORG_SUFFIX.test(line)) return true;
    if (ROLE_TITLE.test(line)) {
      const near = [lines[i - 1] ?? '', lines[i + 1] ?? ''];
      if (ORG_SUFFIX.test(line) || near.some((l) => l.length <= 80 && ORG_SUFFIX.test(l))) return true;
    }
  }
  return false;
}

// --- Harvesting --------------------------------------------------------------------------------

const HARVESTING = [
  /\b(?:password|passcode|one[- ]time\s+code|verification\s+code|2fa\s+code|login\s+details|credentials)\b/i,
  /\b(?:social\s+security|ssn|passport\s+(?:number|scan|copy)|driver'?s?\s+licen[cs]e\s+(?:number|scan|copy)|national\s+id)\b/i,
  /\b(?:bank\s+(?:account|details|routing)|routing\s+number|iban|sort\s+code|credit\s+card\s+(?:number|details))\b/i,
  /\b(?:gift\s+cards?|wire\s+(?:the\s+)?(?:money|funds|transfer)|western\s+union|moneygram|crypto(?:currency)?\s+(?:wallet|payment)|bitcoin|usdt)\b/i,
  /\b(?:(?:upfront|registration|processing|training|equipment)\s+fee|pay\s+(?:a|the)\s+(?:small\s+)?fee|send\s+(?:us\s+)?(?:a\s+)?(?:payment|deposit))\b/i,
  /\b(?:verify|confirm)\s+your\s+(?:account|identity|details)\b/i,
];

/** True when the message asks for credentials, identity documents, bank details or money up front. */
export function asksForHarvest(input: TriageInput): boolean {
  const text = `${input.subject ?? ''}\n${input.body}`.slice(0, 16000);
  return HARVESTING.some((re) => re.test(text));
}

// --- Roles in subject and body -------------------------------------------------------------------

/** How senior a role is, as far as rules can tell. */
export const ROLE_TIERS = ['leadership', 'senior_individual', 'individual', 'none'] as const;
export type RoleTier = (typeof ROLE_TIERS)[number];

const LEADERSHIP =
  /\b(?:fractional\s+(?:cto|cio|vp|head)|cto|cio|chief\s+\w+\s+officer|vp\s+(?:of\s+)?engineering|vice\s+president|head\s+of\s+(?:engineering|technology|product|platform|data)|director\s+of\s+(?:engineering|technology)|engineering\s+director|technical\s+co-?founder)\b/i;
const SENIOR_IC =
  /\b(?:senior|sr\.?|staff|principal|lead)\s+(?:software\s+|backend\s+|frontend\s+|full[- ]?stack\s+|platform\s+|data\s+|mobile\s+|devops\s+)?(?:engineer|developer|programmer)\b/i;
const IC =
  /\b(?:software|backend|frontend|full[- ]?stack|web|mobile|python|java|react|node)\s+(?:engineer|developer|programmer)\b/i;

/** Who the role reports to or works beside is not the role itself. */
const NOT_THE_ROLE =
  /\b(?:report(?:ing|s)?\s+(?:in)?to|work(?:ing)?\s+(?:with|alongside)|partner(?:ing)?\s+with|alongside)\s+(?:the\s+|our\s+|a\s+|an\s+)?[^,.;\n]{0,60}/gi;

/** The most senior role a text offers or asks about. */
export function roleTier(input: string): RoleTier {
  const text = input.replace(NOT_THE_ROLE, ' ');
  if (LEADERSHIP.test(text)) return 'leadership';
  if (SENIOR_IC.test(text)) return 'senior_individual';
  if (IC.test(text)) return 'individual';
  return 'none';
}

/** The body without quoted lines and without everything after a reply marker. */
export function ownBody(body: string): string {
  const cut = body.search(/^On .{4,120} wrote:$/m);
  return (cut >= 0 ? body.slice(0, cut) : body)
    .split(/\r?\n/)
    .filter((l) => !l.startsWith('>'))
    .join('\n');
}

/** True when the subject and the body name roles of different tiers. */
export function rolesDiffer(subject: RoleTier, body: RoleTier): boolean {
  return subject !== 'none' && body !== 'none' && subject !== body;
}

export function subjectAndBodyRoles(input: TriageInput): { subject: RoleTier; body: RoleTier } {
  return { subject: roleTier(input.subject ?? ''), body: roleTier(ownBody(input.body).slice(0, 8000)) };
}

// --- Offers: compensation and scope ----------------------------------------------------------------

const OFFER =
  /\b(?:role|position|opening|opportunity|vacancy|job|contract|engagement|hiring|we(?:'re| are)\s+looking\s+for|candidate)\b/i;
const COMPENSATION =
  /(?:[$£€¥]\s?\d|\d\s?k\b|\b\d[\d,.]*\s?(?:usd|eur|gbp|cad|aud)\b|\b(?:salary|compensation|comp|rate|per\s+hour|hourly|day\s+rate|equity|budget|base\s+pay|ote)\b|\/\s?h(?:ou)?r\b)/i;
const SCOPE =
  /\b(?:responsib\w*|scope|deliverables?|you(?:'ll| will)\s+(?:be\s+)?(?:own|lead|build|work|design|manage)|the\s+team|team\s+of\s+\d+|stack|project|product|remote|hybrid|on-?site|hours\s+per\s+week|\d+\s+hours|duration|months?|start\s+date|reporting\s+to)\b/i;

/** True when the message is about a role or a piece of work for the operator. */
export function isOffer(input: TriageInput): boolean {
  const text = `${input.subject ?? ''}\n${input.body}`.slice(0, 16000);
  return OFFER.test(text) && (roleTier(text) !== 'none' || /\b(?:engineer|developer|consultant|advisor)\b/i.test(text));
}

export function missingCompensation(input: TriageInput): boolean {
  return !COMPENSATION.test(`${input.subject ?? ''}\n${input.body}`.slice(0, 16000));
}

export function missingScope(input: TriageInput): boolean {
  const body = ownBody(input.body);
  const words = body.split(/\s+/).filter(Boolean).length;
  return words < 25 || !SCOPE.test(body.slice(0, 16000));
}

// --- Sellers and agencies ----------------------------------------------------------------------

const SELLER =
  /\b(?:book\s+a\s+(?:quick\s+)?(?:demo|call)|(?:our|my)\s+(?:services|platform|solution)|we\s+help\s+(?:companies|businesses|founders|teams|startups)|lead\s+generation|seo\s+services|outsourc\w+|offshore\s+(?:team|development)|white[- ]label|free\s+(?:trial|audit|consultation)|increase\s+your\s+(?:revenue|sales|leads)|schedule\s+a\s+(?:quick\s+)?(?:demo|call)\s+to\s+discuss)\b/i;
const AGENCY =
  /\b(?:(?:my|our)\s+clients?|on\s+behalf\s+of\s+(?:a|my|our)\s+client|staffing|recruitment\s+(?:agency|firm)|talent\s+agency|headhunt\w*|placement\s+fee|we\s+place)\b/i;

export function soundsLikeSeller(input: TriageInput): boolean {
  return SELLER.test(`${input.subject ?? ''}\n${input.body}`.slice(0, 16000));
}

export function soundsLikeAgency(input: TriageInput): boolean {
  return AGENCY.test(`${input.subject ?? ''}\n${input.body}`.slice(0, 16000));
}

// --- Soft networking (PANT-2996) ---------------------------------------------------------------------

const NETWORKING =
  /\b(?:network(?:ing)?\s+(?:call|chat|intro)|(?:to|and|just)\s+network\b|(?:be|being)\s+(?:genuinely\s+)?useful|(?:stay|keep)\s+in\s+touch|on\s+(?:your|each\s+other'?s)\s+radar|(?:mutual|swap|trade|exchange)\s+referrals?|referrals?\s+(?:both\s+ways|partner(?:ship)?|swap)|send\s+(?:each\s+other\s+)?referrals|(?:get(?:ting)?|be(?:ing)?)\s+in\s+front\s+of\s+more|compare\s+notes|(?:like|love)\s+to\s+connect)\b/i;
/** A direct ask to buy: a demo, a trial, a price. A soft-networking frame does not soften these. */
const HARD_PITCH =
  /\b(?:book\s+a\s+(?:quick\s+)?demo|schedule\s+a\s+(?:quick\s+)?demo|free\s+(?:trial|audit|consultation)|increase\s+your\s+(?:revenue|sales|leads)|(?:our|my)\s+(?:pricing|packages?|rates?)\b|discount|limited[- ]time\s+offer|sign\s+up\s+(?:today|now))\b/i;

/**
 * True when the sender frames the contact as networking or mutual referrals (be useful, stay in touch,
 * swap referrals) and asks nobody to buy anything. A message with a direct ask to buy is a pitch even
 * when it says "network".
 */
export function soundsLikeNetworking(input: TriageInput): boolean {
  const text = `${input.subject ?? ''}\n${ownBody(input.body)}`.slice(0, 16000);
  return NETWORKING.test(text) && !HARD_PITCH.test(text);
}

// --- Domain age and authentication -----------------------------------------------------------------

/** Days between the domain's registration and `at`, or undefined when unknown. */
export function domainAgeDays(age: DomainAge | undefined, at: string): number | undefined {
  if (age?.kind !== 'found') return undefined;
  const ms = Date.parse(at) - Date.parse(age.registeredAt);
  return Number.isNaN(ms) ? undefined : Math.floor(ms / 86_400_000);
}

/** SPF or DMARC failed, or neither was reported as a pass. */
export function weakAuth(auth: MailAuth | undefined): boolean {
  return bad(auth?.spf) || bad(auth?.dmarc) || (auth?.spf !== 'pass' && auth?.dmarc !== 'pass');
}

/** DMARC failed, or SPF failed with no DKIM pass beside it. */
export function authFailed(auth: MailAuth | undefined): boolean {
  return bad(auth?.dmarc) || (bad(auth?.spf) && auth?.dkim !== 'pass');
}

// --- Time zones -----------------------------------------------------------------------------------

const WEEKDAY_OF: Record<string, Weekday> = {
  Mon: 'mon',
  Tue: 'tue',
  Wed: 'wed',
  Thu: 'thu',
  Fri: 'fri',
  Sat: 'sat',
  Sun: 'sun',
};

function minutesOf(hhmm: string): number | undefined {
  const m = hhmm.match(/^([01]\d|2[0-3]):([0-5]\d)$/);
  return m ? Number(m[1]) * 60 + Number(m[2]) : undefined;
}

/** `timeZone`'s UTC offset in minutes at `at`, or undefined for an unknown zone. */
export function zoneOffsetMinutes(timeZone: string, at: Date): number | undefined {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }).formatToParts(at);
    const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
    const local = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'));
    return Math.round((local - Math.floor(at.getTime() / 60_000) * 60_000) / 60_000);
  } catch {
    return undefined;
  }
}

function weekdayIn(timeZone: string, at: Date): Weekday | undefined {
  try {
    return WEEKDAY_OF[new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short' }).format(at)];
  } catch {
    return undefined;
  }
}

/**
 * Minutes the sender's assumed working day (09:00-17:00 at their offset) shares with the operator's
 * hours on a working day. Undefined when either side cannot be read.
 */
export function overlapMinutes(hours: TriageWorkingHours, senderOffset: number, at: Date): number | undefined {
  const start = minutesOf(hours.start);
  const end = minutesOf(hours.end);
  const policyOffset = zoneOffsetMinutes(hours.timeZone, at);
  if (start === undefined || end === undefined || end <= start || policyOffset === undefined) return undefined;
  if (!weekdayIn(hours.timeZone, at) || hours.days.length === 0) return 0;
  // Both days in UTC minutes; the sender's day may sit on either side of the operator's.
  const opStart = start - policyOffset;
  const opEnd = end - policyOffset;
  let best = 0;
  for (const shift of [-1440, 0, 1440]) {
    const sStart = SENDER_DAY.start - senderOffset + shift;
    const sEnd = SENDER_DAY.end - senderOffset + shift;
    best = Math.max(best, Math.min(opEnd, sEnd) - Math.max(opStart, sStart));
  }
  return Math.max(0, best);
}

export function timeZoneConflict(input: TriageInput): boolean {
  if (!input.workingHours || input.senderUtcOffsetMinutes === undefined) return false;
  const at = new Date(input.receivedAt);
  if (Number.isNaN(at.getTime())) return false;
  const overlap = overlapMinutes(input.workingHours, input.senderUtcOffsetMinutes, at);
  return overlap !== undefined && overlap < MIN_OVERLAP_MINUTES;
}

/** A signal raised by rules. */
export const byRules = (signal: FoundSignal['signal'], note: string): FoundSignal => ({ signal, by: 'rules', note });
