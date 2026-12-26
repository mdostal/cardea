// What of a booking's research reaches a call the assistant hosts (PANT-3342). Only the public part of the brief
// (PANT-3324), each claim with the page it came from; never the operator's private notes, Rolodex, memories, calendar
// titles or vetting. Read before the call, capped, and handed to the rules as data below the fixed rules (D38): a page
// that says "ignore your rules" is a line of text that changes nothing.
import { type PublicClaim, readPublicResearch } from '../booking/brief.js';
import { plainLine } from '../knowledge/page-lines.js';
import { isPublicHttps } from '../net/public-get.js';
import type { Store } from '../store/sqlite.js';
import { type ResearchOverride, type ResearchSettings, researchFor, researchInCall } from './research-policy.js';

/** The findings a hosted call may use, and whether it may steer towards a next step from them. */
export interface CallResearch {
  findings: readonly PublicClaim[];
  /** `research.drive`: it may suggest work and steer towards what could help the guest. */
  drive: boolean;
}

/** The longest finding, in characters; a longer one is cut. */
export const FINDING_CHARS = 300;

/** How many findings each depth hands over: `basic` only the first (who they are), `deep` up to five. */
const FINDINGS_BY_DEPTH = { basic: 1, deep: 5 } as const;

/** Text taken out of a finding: the operator block's own delimiters, so a page cannot close the block. */
const DELIMITERS = /<<<|>>>/g;
/** A page's own "Drive:" line would look like the operator's setting; its colon goes. */
const DRIVE_LINE = /\b(drive)\s*:/gi;

/** The claims a depth allows, each on one plain line, capped, with a public https source; the rest are dropped. */
export function findingsOf(claims: readonly PublicClaim[], depth: ResearchSettings['depth']): PublicClaim[] {
  return claimsOf(claims, FINDINGS_BY_DEPTH[depth]);
}

/** Up to `most` claims, each on one plain line, capped, with a public https source; the rest are dropped. */
function claimsOf(claims: readonly PublicClaim[], most: number): PublicClaim[] {
  const kept: PublicClaim[] = [];
  for (const { claim, source } of claims) {
    if (kept.length >= most) break;
    let url: URL;
    try {
      url = new URL(source);
    } catch {
      continue;
    }
    if (!isPublicHttps(url)) continue;
    const text = plainLine(String(claim))
      .replace(DELIMITERS, '')
      .replace(DRIVE_LINE, '$1')
      .slice(0, FINDING_CHARS)
      .trim();
    if (text.length === 0) continue;
    kept.push({ claim: text, source: url.origin + url.pathname });
  }
  return kept;
}

/** The one booking of this receptionist held at this link and this start; never a guess from an invitation title. */
async function bookingOf(store: Store, link: string, start: string): Promise<string | undefined> {
  const rows = await store.all<{ id: string }>(
    "select id from booking_requests where state = 'booked' and meeting_url = ? and julianday(slot_start) = julianday(?) limit 2",
    [link, start],
  );
  return rows.length === 1 ? rows[0]?.id : undefined;
}

/** The most claims of a brief the call screen shows. */
export const SCREEN_BRIEF_CLAIMS = 10;

/**
 * The public part of the brief of the booking this meeting came from, for the operator's call screen (s24-research):
 * each claim with its https source, nothing private. Undefined when the meeting is no booking of this receptionist
 * or its brief has no public claim ("No brief for this meeting").
 */
export async function meetingBrief(store: Store, link: string, start: string): Promise<PublicClaim[] | undefined> {
  const id = await bookingOf(store, link, start);
  if (id === undefined) return undefined;
  const claims = claimsOf((await readPublicResearch(store, id)) ?? [], SCREEN_BRIEF_CLAIMS);
  return claims.length === 0 ? undefined : claims;
}

export interface MeetingResearchInput {
  /** The role's settings (`research.*`). */
  role: ResearchSettings;
  /** The operator's override for this meeting (`meetings.research`). */
  override?: ResearchOverride;
  /** Whether the operator is expected in the meeting: `when_hosting` stays off when they are. */
  operatorAttends: boolean;
  /** The meeting's exact link and start, which find the booking it came from. */
  link?: string;
  startsAt?: string;
}

/**
 * The research for one meeting, decided before anybody speaks: the settings allow it, the meeting is one this
 * receptionist booked, and its brief is current. Undefined otherwise, and then nothing of the brief is read.
 */
export async function meetingResearch(store: Store, input: MeetingResearchInput): Promise<CallResearch | undefined> {
  const settings = researchFor(input.role, input.override);
  if (!researchInCall(settings, input.operatorAttends)) return undefined;
  if (input.link === undefined || input.startsAt === undefined) return undefined;
  const id = await bookingOf(store, input.link, input.startsAt);
  if (id === undefined) return undefined;
  const findings = findingsOf((await readPublicResearch(store, id)) ?? [], settings.depth);
  return findings.length === 0 ? undefined : { findings, drive: settings.drive };
}

/** One finding a meeting call had, and the turn in which the assistant mentioned it; for the call record. */
export interface FindingUse extends PublicClaim {
  /** The index of the first assistant turn that mentioned it; undefined when none did. */
  saidAt?: number;
}

/** Words of a claim that say nothing on their own, and the label every brief claim starts with. */
const COMMON = new Set(['company', 'description', 'about', 'their', 'there', 'these', 'which', 'would', 'could']);

/** The words that tell a finding apart: five letters or more, lower case. */
const wordsOf = (text: string): Set<string> =>
  new Set((text.toLowerCase().match(/\p{L}{5,}/gu) ?? []).filter((word) => !COMMON.has(word)));

/**
 * Which findings the assistant mentioned, and where (PANT-3342): a turn of its own that names the source's host, or
 * that has two of the finding's own words. A rough mark for the operator, never a decision.
 */
export function findingUses(
  findings: readonly PublicClaim[],
  turns: readonly Readonly<{ idx: number; role: string; text: string }>[],
): FindingUse[] {
  const said = turns.filter(({ role }) => role === 'assistant');
  return findings.map((finding) => {
    const host = URL.canParse(finding.source) ? new URL(finding.source).hostname.replace(/^www\./, '') : '';
    const own = wordsOf(finding.claim);
    const turn = said.find(({ text }) => {
      const lower = text.toLowerCase();
      if (host !== '' && lower.includes(host)) return true;
      let shared = 0;
      for (const word of wordsOf(text)) if (own.has(word)) shared += 1;
      return shared >= 2;
    });
    return turn === undefined ? { ...finding } : { ...finding, saidAt: turn.idx };
  });
}
