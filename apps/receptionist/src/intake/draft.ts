// From a checklist to a draft (S16-09): one setup file per receptionist and the questions still open. The
// `setup` part holds only fields the scripted setup takes (slug, answers, booking), so S16-10 can turn it
// into a receptionist; everything else is written down for the person who reads it. Nothing is applied
// here, and nothing that widens what callers hear is ever filled in: those are listed, to be approved at
// the terminal (D41).
import { stringify } from 'yaml';
import { type ResearchSettings, researchForTemplate, researchRaises } from '../settings/research.js';
import { freeShortName, shortNameFrom } from '../wizard/short-name.js';
import { SOUND_KEY } from '../wizard/steps/sound.js';
import { type Answer, active, answerOf, type Checklist, type Draftee, given } from './checklist.js';
import { COMPANY_ITEMS, ITEMS, type ItemId, OWN_ITEMS } from './items.js';
import { confirmed } from './readback.js';

const BRAND_MAX = 80;
const BLURB_MAX = 280;

export interface DraftView {
  id: string;
  slug: string;
  label: string;
  confirmed: boolean;
  /** The name the receptionist goes by, when one was given. Never the company's: that is `setup.answers.brand`. */
  receptionistName?: string;
  setup: {
    slug: string;
    answers: Record<string, string>;
    booking?: { mode: 'off' | 'hold' | 'book' };
  };
  /** Knowledge levels its callers would be given; granted at the terminal, never by this draft. */
  levels: string[];
  /** Every item that applies to it, as said or assumed. */
  items: { item: ItemId; state: Answer['state']; value: string; quote?: string }[];
  /**
   * What it could do with the research brief in calls it hosts (PANT-3342), drafted from its job: a receptionist whose
   * job is selling looks deeper and may suggest work. Only suggested: more than the defaults is approved at the
   * terminal (D41), so it is never in `setup`.
   */
  research: ResearchSettings;
  open: string[];
}

/** What somebody has to approve or do themselves, whatever was said in the interview. */
export const NEEDS_A_PERSON = [
  'Let it answer callers (it starts with answering off).',
  'Choose what callers may hear, and write that information down.',
  'Choose whether calls are recorded.',
  'Enter the number to forward to in the setup wizard.',
  'Enter keys and passwords in the setup wizard.',
] as const;

/** A job that is about selling, in the words of `purpose`. Not `call_kinds`: "turn sales calls down" is not a job. */
const SELLING = /\b(sales?|sell(s|ing)?|prospects?|leads?|new business|deals?)\b/i;

/** The research a receptionist's job suggests (PANT-3342): the sales template's when it sells, else the defaults. */
function researchOfJob(list: Checklist, one: Draftee): ResearchSettings {
  const purpose = answerOf(list, one, 'purpose');
  return researchForTemplate(purpose?.state === 'known' && SELLING.test(purpose.value) ? 'sales' : 'default');
}

const cut = (text: string, max: number): string => (text.length <= max ? text : text.slice(0, max).trimEnd());

/** Why one item is still open; undefined when it is not. Fixed text and the item id. */
function openLine(item: ItemId, answer: Answer | undefined): string | undefined {
  const { about, blank } = ITEMS[item];
  if (answer === undefined) return `${item}: not asked yet (${about}).`;
  if (answer.state === 'known') return undefined;
  return blank ? `${item}: not given (${about}).` : `${item}: assumed, not confirmed (${about}).`;
}

function openOf(list: Checklist, one: Draftee): string[] {
  const open: string[] = [];
  for (const item of OWN_ITEMS) {
    const line = openLine(item, answerOf(list, one, item));
    if (line !== undefined) open.push(line);
  }
  if (!confirmed(list, one)) open.push('Not all of what was read back was agreed to yet.');
  return open;
}

/** The questions for the whole company that nobody has answered. Fixed text and item ids, no words of theirs. */
export function openQuestionsOf(list: Checklist): string[] {
  const open: string[] = [];
  for (const item of COMPANY_ITEMS) {
    if (item === 'other') continue;
    const line = openLine(item, list.company[item]);
    if (line !== undefined) open.push(line);
  }
  if (list.company.booking?.choice !== undefined && list.company.booking.choice !== 'off') {
    open.push('booking: connect the calendar in the setup wizard.');
  }
  if (list.unfiled.length > 0) {
    open.push('Some of what was said fits none of the questions: see also_said.');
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
    const blurb = [purpose?.value, given('business', list.company.business)].filter(Boolean).join('. ');
    const brand = given('company_name', list.company.company_name);
    const name = given('name', list.company.name);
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
      confirmed: confirmed(list, one),
      ...(name === undefined ? {} : { receptionistName: name }),
      setup: {
        slug,
        answers: {
          ...(brand === undefined ? {} : { brand: cut(brand, BRAND_MAX) }),
          ...(blurb === '' ? {} : { blurb: cut(blurb, BLURB_MAX) }),
          type: levels?.choice === 'inside' ? 'internal-call-centre' : 'full',
          ...(tone === 'casual' || tone === 'polished' || tone === 'brief' ? { [SOUND_KEY]: tone } : {}),
        },
        // Straight into the calendar is a widening: the draft holds times until a person says otherwise.
        ...(booking === undefined ? {} : { booking: { mode: booking === 'off' ? 'off' : 'hold' } }),
      },
      levels: inside ? ['public', 'receptionist'] : ['public'],
      items,
      research: researchOfJob(list, one),
      open: openOf(list, one),
    };
  });
}

/** The draft file of one receptionist, as YAML. */
export function draftFile(list: Checklist, draft: DraftView): string {
  const wantsBook = list.company.booking?.choice === 'book';
  const { research } = draft;
  const raises = researchRaises.depth('basic', research.depth) || researchRaises.drive(false, research.drive);
  return `# Draft from a setup interview. Nothing here is applied. "said" is in the person's own words.\n${stringify({
    setup: draft.setup,
    ...(draft.receptionistName === undefined ? {} : { receptionist_name: draft.receptionistName }),
    needs_a_person: [
      ...NEEDS_A_PERSON,
      ...(wantsBook ? ['They asked for bookings straight into the calendar; the draft holds each for a person.'] : []),
      ...(raises ? ['Its job is selling: approve the suggested research at the terminal, or the defaults stay.'] : []),
    ],
    suggested_knowledge_levels: draft.levels,
    suggested_research: research,
    answers: Object.fromEntries(
      draft.items.map(({ item, state, value, quote }) => [item, { state, value, ...(quote ? { said: quote } : {}) }]),
    ),
    ...(list.unfiled.length === 0 ? {} : { also_said: list.unfiled }),
    open_questions: [...draft.open, ...openQuestionsOf(list)],
  })}`;
}
