// A call's or meeting's notes as plain text, for Copy on the meeting page (PANT-3659): summary, decisions,
// action items with their ticks, then topics, in the order the page shows them. The words came from the
// meeting, so they are copied as the text they are and never as markup. Nothing in it points back at this
// install: an address of this install is left out, whether the notes carry it or not, so pasted notes do not
// hand anyone a way in.
import type { CallNotesKind, CallNotesOwner, OperationOutput, Untrusted } from '../api/operations';
import { untrustedAt } from '../api/operations';

export type NotesData = OperationOutput<'calls.notes'>;

export const OWNERS: Record<Exclude<CallNotesOwner, 'someone'>, string> = {
  operator: 'You',
  caller: 'Caller',
  receptionist: 'Receptionist',
  unassigned: 'Nobody yet',
};

/** In a meeting nobody is a caller (PANT-3740): the others are in the meeting, and the operator's own microphone is you. */
export const IN_MEETING = 'Someone in the meeting';

export const ownerText = (owner: Exclude<CallNotesOwner, 'someone'>, meeting = false): string =>
  meeting && owner === 'caller' ? IN_MEETING : OWNERS[owner];

/** Who said a quote, as the page names them; a call's notes keep the server's words. */
export function saidByText(name: string, meeting = false): string {
  if (!meeting) return name;
  if (name === 'Caller') return IN_MEETING;
  const inside = /^Caller \((.+)\)$/.exec(name)?.[1];
  return inside === 'Operator microphone' ? 'You' : (inside ?? name);
}

export const KINDS: Record<CallNotesKind, string> = { request: 'Asked for', complaint: 'Complaint', agreed: 'Agreed' };

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Takes out every address of this install: a full address on `origin`, and a path under the page's own base
 * (`/ui/...`), which is a link to this install once pasted next to its address.
 */
export function withoutInstallLinks(text: string, origin: string, base = '/ui'): string {
  let out = text;
  if (origin) out = out.replace(new RegExp(`${escapeRegExp(origin)}[^\\s)\\]>"']*`, 'gi'), '');
  if (base) out = out.replace(new RegExp(`(^|[\\s(\\[<"'])${escapeRegExp(base)}/[^\\s)\\]>"']*`, 'g'), '$1');
  return out
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/ +([.,;:])/g, '$1')
    .trim();
}

export interface NotesTextOptions {
  /** The first line: what the notes are of, for example the meeting's time. */
  heading?: string;
  /** This install's address; the page's own `location.origin`. */
  origin: string;
  base?: string;
  /** Notes of a meeting, not of a call: see `IN_MEETING`. */
  meeting?: boolean;
}

/** The notes as plain text, one part after the other; empty parts are left out. */
export function notesAsText(data: NotesData, untrusted: Untrusted, options: NotesTextOptions): string {
  const clean = (text: string) => withoutInstallLinks(text, options.origin, options.base);
  const at = (path: string) => clean(untrustedAt(untrusted, path)?.text ?? '');
  const parts: string[] = [];
  if (options.heading) parts.push(clean(options.heading));

  const summary = at('summary');
  if (summary) parts.push(`Summary\n${summary}`);

  const decisions = (data.decisions ?? []).flatMap((_, d) => {
    const text = at(`decisions[${d}].text`);
    if (!text) return [];
    const words = at(`decisions[${d}].words`);
    const by = saidByText(at(`decisions[${d}].said_by`), options.meeting);
    return [`- ${text}${words ? ` ("${words}"${by ? `, ${by}` : ''})` : ''}`];
  });
  if (decisions.length > 0) parts.push(`Decisions\n${decisions.join('\n')}`);

  const actions = (data.actions ?? []).flatMap((action, a) => {
    const text = at(`actions[${a}].text`);
    if (!text) return [];
    const owner =
      action.owner === 'someone'
        ? at(`actions[${a}].owner_name`) || 'Someone'
        : ownerText(action.owner, options.meeting);
    const due = action.due ? `, due ${action.due}` : '';
    return [`[${action.done ? 'x' : ' '}] ${KINDS[action.kind ?? 'agreed']}: ${text} (owner: ${owner}${due})`];
  });
  if (actions.length > 0) parts.push(`Action items\n${actions.join('\n')}`);

  const topics = (data.topics ?? []).flatMap((topic, t) => {
    const title = at(`topics[${t}].title`);
    const points = topic.points.map((_, p) => at(`topics[${t}].points[${p}].text`)).filter(Boolean);
    if (!title && points.length === 0) return [];
    return [[title, ...points.map((point) => `- ${point}`)].filter(Boolean).join('\n')];
  });
  if (topics.length > 0) parts.push(`Topics\n${topics.join('\n\n')}`);

  return `${parts.join('\n\n')}\n`;
}
