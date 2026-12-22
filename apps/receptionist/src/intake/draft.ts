// From a checklist to a draft (S16-09): one setup file per receptionist and the questions still open. The
// `setup` part holds only fields the scripted setup takes (slug, answers, booking), so S16-10 can turn it
// into a receptionist; everything else is written down for the person who reads it. Nothing is applied
// here, and nothing that widens what callers hear is ever filled in: those are listed, to be approved at
// the terminal (D41).
import { stringify } from 'yaml';
import { freeShortName, shortNameFrom } from '../wizard/short-name.js';
import { SOUND_KEY } from '../wizard/steps/sound.js';
import { type Answer, active, answerOf, type Checklist, type Draftee } from './checklist.js';
import { COMPANY_ITEMS, ITEMS, type ItemId, OWN_ITEMS } from './items.js';

const BRAND_MAX = 80;
const BLURB_MAX = 280;

export interface DraftView {
  id: string;
  slug: string;
  label: string;
  confirmed: boolean;
  setup: {
    slug: string;
    answers: Record<string, string>;
    booking?: { mode: 'off' | 'hold' | 'book' };
  };
  /** Knowledge levels its callers would be given; granted at the terminal, never by this draft. */
  levels: string[];
  /** Every item that applies to it, as said or assumed. */
  items: { item: ItemId; state: Answer['state']; value: string; quote?: string }[];
  open: string[];
}

/** What somebody has to approve or do themselves, whatever was said in the interview. */
export const NEEDS_A_PERSON = [
  'Let it answer callers (it starts with answering off).',
  'Choose what callers may hear, and write that information down.',
  'Choose whether calls are recorded.',
  'Enter keys and passwords in the setup wizard.',
] as const;

const known = (answer: Answer | undefined): string | undefined =>
  answer?.state === 'known' ? answer.value : undefined;

const cut = (text: string, max: number): string => (text.length <= max ? text : text.slice(0, max).trimEnd());

function openOf(list: Checklist, one: Draftee): string[] {
  const open: string[] = [];
  for (const item of OWN_ITEMS) {
    const answer = answerOf(list, one, item);
    if (answer === undefined) open.push(`${item}: not asked yet (${ITEMS[item].about}).`);
    else if (answer.state === 'assumed') open.push(`${item}: assumed, not confirmed (${ITEMS[item].about}).`);
  }
  if (!one.confirmed) open.push('Its summary was not agreed to yet.');
  return open;
}

/** The questions for the whole company that nobody has answered. Fixed text and item ids, no words of theirs. */
export function openQuestionsOf(list: Checklist): string[] {
  const open: string[] = [];
  for (const item of COMPANY_ITEMS) {
    if (item === 'other') continue;
    const answer = list.company[item];
    if (answer === undefined) open.push(`${item}: not asked yet (${ITEMS[item].about}).`);
    else if (answer.state === 'assumed') open.push(`${item}: assumed, not confirmed (${ITEMS[item].about}).`);
  }
  if (list.company.booking?.choice !== undefined && list.company.booking.choice !== 'off') {
    open.push('booking: connect the calendar in the setup wizard.');
  }
  if (list.secretsRemoved > 0) {
    open.push('A password or code was read out and not kept: they enter it themselves in the setup wizard.');
  }
  return open;
}

/** One draft per receptionist wanted, in the order they came up. */
export function draftsOf(list: Checklist, taken: Iterable<string> = []): DraftView[] {
  const used = new Set(taken);
  return active(list).map((one) => {
    const slug = freeShortName(shortNameFrom(one.label) ?? 'receptionist', used) ?? one.id;
    used.add(slug);
    const levels = answerOf(list, one, 'levels');
    const inside = levels?.choice === 'inside' || levels?.choice === 'both';
    const purpose = answerOf(list, one, 'purpose');
    const tone = list.company.tone?.choice;
    const booking = list.company.booking?.choice;
    const blurb = [purpose?.value, known(list.company.business)].filter(Boolean).join('. ');
    const items = [...COMPANY_ITEMS, ...OWN_ITEMS].flatMap((item) => {
      const answer = answerOf(list, one, item);
      return answer === undefined
        ? []
        : [{ item, state: answer.state, value: answer.value, ...(answer.quote ? { quote: answer.quote } : {}) }];
    });
    return {
      id: one.id,
      slug,
      label: one.label,
      confirmed: one.confirmed,
      setup: {
        slug,
        answers: {
          brand: cut(known(list.company.name) ?? one.label, BRAND_MAX),
          ...(blurb === '' ? {} : { blurb: cut(blurb, BLURB_MAX) }),
          type: levels?.choice === 'inside' ? 'internal-call-centre' : 'full',
          ...(tone === 'casual' || tone === 'polished' || tone === 'brief' ? { [SOUND_KEY]: tone } : {}),
        },
        // Straight into the calendar is a widening: the draft holds times until a person says otherwise.
        ...(booking === undefined ? {} : { booking: { mode: booking === 'off' ? 'off' : 'hold' } }),
      },
      levels: inside ? ['public', 'receptionist'] : ['public'],
      items,
      open: openOf(list, one),
    };
  });
}

/** The draft file of one receptionist, as YAML. */
export function draftFile(list: Checklist, draft: DraftView): string {
  const wantsBook = list.company.booking?.choice === 'book';
  return `# Draft from a setup interview. Nothing here is applied. "said" is in the person's own words.\n${stringify({
    setup: draft.setup,
    needs_a_person: [
      ...NEEDS_A_PERSON,
      ...(wantsBook ? ['They asked for bookings straight into the calendar; the draft holds each for a person.'] : []),
    ],
    suggested_knowledge_levels: draft.levels,
    answers: Object.fromEntries(
      draft.items.map(({ item, state, value, quote }) => [item, { state, value, ...(quote ? { said: quote } : {}) }]),
    ),
    open_questions: [...draft.open, ...openQuestionsOf(list)],
  })}`;
}
