// The proposals a meeting makes (PANT-2884, D81): one per person its contact extraction found
// (PANT-2759), each with where and when they were met, a link back to the meeting on the operator
// listener, and who introduced them when someone did. Cardea made the ids, the meeting time and the
// link; everything a person wrote in chat or said aloud, and the invitation's title, goes in the
// `untrusted` half and stays there (D38). Pure: nothing here reads a store or talks to a sink.
import { createHash } from 'node:crypto';
import { deriveContactId } from '../contracts/contact.js';
import {
  type ContactProposal,
  contactProposalSchema,
  deriveInstallRef,
  type UntrustedContact,
} from '../contracts/contacts-sink.js';
import { type Evidence, type Message, suspicious } from '../meetings/contact-extraction.js';

/** What Cardea holds about the meeting itself; `title` came with the invitation and is untrusted. */
export interface MeetingFacts {
  id: string;
  title: string | null;
  platform: string;
  startsAt: string;
}

/** One reviewed person: the stable `person` of a `meeting_contacts` row and its evidence. */
export interface MeetingPerson {
  person: string;
  fields: Evidence[];
}

const ID = /^[A-Za-z0-9._:-]{1,128}$/;
const PLATFORMS: Readonly<Record<string, string>> = {
  zoom: 'Zoom',
  google_meet: 'Google Meet',
  teams: 'Teams',
  webex: 'Webex',
};

const refOf = (meetingId: string): string =>
  ID.test(meetingId) ? meetingId : `meeting-${createHash('sha256').update(meetingId).digest('hex').slice(0, 24)}`;

/** The install-scoped contact id of one person met in one meeting; never a channel identity, which chat only claims. */
export function meetingPersonContactId(salt: string, meetingId: string, person: string): string {
  return deriveContactId(salt, 'meeting', `person:${meetingId}:${person}`);
}

/** `Zoom meeting "Title"`, or the platform alone; at most 500 characters. */
function where(meeting: MeetingFacts): string {
  const platform = PLATFORMS[meeting.platform];
  const kind = platform === undefined ? 'Meeting' : `${platform} meeting`;
  const title = meeting.title?.replace(/\s+/g, ' ').trim();
  return (title ? `${kind} "${title.slice(0, 400)}"` : kind).slice(0, 500);
}

const literal = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const first = (name: string): string => name.trim().split(/\s+/)[0] ?? '';
const nameOf = (person: MeetingPerson): string | undefined =>
  person.fields.find((e) => e.field === 'name')?.value.trim() || undefined;

/**
 * Who introduced whom: a message or a turn where its author introduces another person the meeting
 * found ("let me introduce Bram", "meet Celeste Ortiz", "introducing Bram to Celeste"). A full name, or a
 * first name only one person has, names a person; nobody is ever made up from an introduction, and a
 * message that reads like an instruction introduces nobody, nor does a greeting ("nice to meet Bram"). The
 * first introduction of a person wins.
 */
export function findIntroductions(
  messages: readonly Message[],
  people: readonly MeetingPerson[],
): Map<string, { introducedBy: string; to?: string }> {
  const named = people.flatMap((p) => {
    const name = nameOf(p);
    return name === undefined ? [] : [{ person: p.person, name }];
  });
  const firsts = new Map<string, number>();
  for (const { name } of named) firsts.set(first(name).toLowerCase(), (firsts.get(first(name).toLowerCase()) ?? 0) + 1);
  const spellings = named.map(({ person, name }) => {
    const forms = [name];
    if (first(name) !== name && firsts.get(first(name).toLowerCase()) === 1) forms.push(first(name));
    return { person, name, pattern: forms.map(literal).join('|') };
  });
  const found = new Map<string, { introducedBy: string; to?: string }>();
  for (const message of messages) {
    const author = message.author.trim();
    if (author === '' || /^you$/i.test(author) || suspicious.test(message.text)) continue;
    for (const target of spellings) {
      if (found.has(target.person) || target.name.toLowerCase() === author.toLowerCase()) continue;
      const said = new RegExp(
        `\\b(?:introduce|introducing|(?<!\\bto\\s+)meet|say (?:hi|hello) to)\\s+(?:${target.pattern})\\b(?:\\s+to\\s+(.{1,200}))?`,
        'i',
      ).exec(message.text);
      if (said === null) continue;
      const toText = said[1]?.toLowerCase() ?? '';
      const to = spellings.find(
        (other) => other.person !== target.person && new RegExp(`^(?:${other.pattern})\\b`, 'i').test(toText),
      );
      found.set(target.person, {
        introducedBy: author.slice(0, 200),
        ...(to === undefined ? {} : { to: to.name.slice(0, 200) }),
      });
    }
  }
  return found;
}

/** The untrusted half for one person, from the evidence the review holds. */
function untrustedOf(person: MeetingPerson, met: string): UntrustedContact {
  const values = (field: Evidence['field']) =>
    person.fields
      .filter((e) => e.field === field)
      .map((e) => e.value.trim())
      .filter((v) => v !== '');
  const one = (field: Evidence['field'], max: number) => values(field)[0]?.slice(0, max);
  const handles = [
    ...values('linkedin').map((value) => ({ kind: 'linkedin' as const, value })),
    ...values('website').map((value) => ({ kind: 'site' as const, value })),
    ...values('company_linkedin').map((value) => ({ kind: 'other' as const, value })),
  ].filter((h) => h.value.length <= 2048);
  const name = one('name', 200);
  const org = one('company', 200);
  const title = one('role', 200);
  // The person's own words about what they offer: a verbatim quote of what they wrote or said.
  const summary = one('intro', 2000);
  return {
    ...(name === undefined ? {} : { name }),
    emails: [...new Set(values('email').map((v) => v.toLowerCase()))].filter((v) => v.length <= 254).slice(0, 10),
    phones: [...new Set(values('phone'))].filter((v) => v.length <= 40).slice(0, 10),
    handles: handles.slice(0, 10),
    ...(org === undefined ? {} : { org }),
    ...(title === undefined ? {} : { title }),
    met: { where: met },
    ...(summary === undefined ? {} : { summary }),
  };
}

/** One proposal per person the meeting found; a person whose details the contract refuses is left out. */
export function proposalsFromMeeting(input: {
  meeting: MeetingFacts;
  people: readonly MeetingPerson[];
  messages: readonly Message[];
  salt: string;
  receptionist: string;
  /** The operator listener's address, when the service runs; the proposal then links to the meeting. */
  operatorUrl?: string | undefined;
}): ContactProposal[] {
  const { meeting } = input;
  const met = where(meeting);
  const at = new Date(meeting.startsAt);
  const intros = findIntroductions(input.messages, input.people);
  const link =
    input.operatorUrl === undefined
      ? undefined
      : `${input.operatorUrl.replace(/\/$/, '')}/ui/meetings?meeting=${encodeURIComponent(meeting.id)}`;
  const proposals: ContactProposal[] = [];
  for (const person of input.people) {
    const intro = intros.get(person.person);
    const parsed = contactProposalSchema.safeParse({
      source: {
        system: 'cardea',
        install: deriveInstallRef(input.salt),
        receptionist: input.receptionist,
        kind: 'meeting',
        ref: refOf(meeting.id),
        // When they were met: the meeting's start, as Cardea holds it.
        at: Number.isNaN(at.getTime()) ? meeting.startsAt : at.toISOString(),
        ...(link === undefined ? {} : { link }),
      },
      cardeaContactId: meetingPersonContactId(input.salt, meeting.id, person.person),
      untrusted: {
        ...untrustedOf(person, met),
        ...(intro === undefined ? {} : { intro: { ...intro, where: met } }),
      },
      trusted: {},
    });
    if (parsed.success) proposals.push(parsed.data);
  }
  return proposals;
}
