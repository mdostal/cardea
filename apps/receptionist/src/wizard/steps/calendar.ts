// The wizard's invitation steps (j3-calendar-contract-ics, meetings plan 4.5, J3.131): which events of
// the calendar are invitations to this receptionist. Asked after the steps of whatever calendar adapter
// was chosen, so a new adapter gets the question with no wiring of its own. Both answers are protected
// settings: on an existing receptionist only a person at the prompt changes them.
import type { Answers } from '@cardea/conversation';
import { DEFAULT_MEETING_OPENING_LINE, renderOpeningLine } from '../../meetings/behaviour/lines.js';
import {
  type InvitationsChoice,
  MEETING_ADDRESS,
  MEETING_OPENING_LINE_MAX,
  MEETING_SELECT,
  MEETING_STT,
  type MeetingSettings,
} from '../../settings/schema.js';
import type { CoreWizardStep } from '../plan.js';
import { MEETING_RECORD_AUDIO_KEY } from './recording.js';

export const INVITATIONS_STEP_ID = 'invitations';

/**
 * On the review page of any setup with a calendar (S13.5, D16): the calendar policy is the operator's own
 * file, imported after setup with a command a person approves at the terminal.
 */
export const CALENDAR_POLICY_NOTE =
  'Calendar policy (hard blocks, booking tiers and their pages, fallbacks): not asked here. Write it in a file like examples/calendar-policy.example.yaml, then run: cardea policy import <slug> --file <your-policy.yaml> (you confirm it at the terminal).';
export const INVITE_ADDRESS_STEP_ID = 'invite_address';
export const JOIN_MEETINGS_STEP_ID = 'meetings_join';
export const OPENING_LINE_STEP_ID = 'meeting_opening_line';

export const INVITATIONS_SELECT_KEY = 'meetings.select';
export const INVITE_ADDRESS_KEY = 'meetings.invite_address';
export const OPENING_LINE_KEY = 'meetings.opening_line';
/** Whether the receptionist joins online meetings from its calendar at all (PANT-3161). */
export const JOIN_MEETINGS_KEY = 'meetings.join';

/** What an existing receptionist uses now; Enter keeps it. */
export type InvitationsAsk = Pick<MeetingSettings, 'select' | 'invite_address' | 'opening_line'> & {
  /** Whether it joins meetings now: Enter keeps it ('off' means it does not). */
  stt?: MeetingSettings['stt'];
  auto_join?: MeetingSettings['auto_join'];
  /** Whether at least one configured meeting joiner can record audio. */
  canRecord?: boolean;
};

const SINGLE_LINE = /^[^\p{Cc}]+$/u;

const [ATTENDEE] = MEETING_SELECT;

/** Lower case, as it is stored and compared. */
const addressOf = (value: Answers[string]): string => (typeof value === 'string' ? value.trim().toLowerCase() : '');

/** Whether only the events that invite one address count, so that the address has to be asked. */
export const asksForAddress = (answers: Answers): boolean => answers[INVITATIONS_SELECT_KEY] === ATTENDEE;

/**
 * Asked once a calendar is chosen (PANT-3161): a phone receptionist was walked through four meeting
 * screens, one of them required, only because it reads a calendar. The meeting screens follow a yes.
 */
export function joinMeetingsStep(join: boolean): CoreWizardStep {
  return {
    id: JOIN_MEETINGS_STEP_ID,
    title: 'Online meetings',
    help: [
      'The receptionist can also join online meetings it is invited to on your calendar, and speak for you there.',
      'Phone calls are not affected. Not sure? Answer no; you can turn it on later in settings.',
    ].join('\n'),
    fields: [
      {
        name: JOIN_MEETINGS_KEY,
        label: 'Should it also join online meetings from your calendar?',
        kind: 'boolean',
        required: true,
        default: join,
        labels: { yes: 'yes, join meetings', no: 'no, calls only' },
      },
    ],
  };
}

/** Whether the answers say yes to joining meetings; answers written before the question are read as yes. */
export const asksMeetings = (answers: Answers): boolean =>
  answers[JOIN_MEETINGS_KEY] === undefined ? answersMeetings(answers) : answers[JOIN_MEETINGS_KEY] === true;

/** Whether answers written before the meetings question carry any of its follow-ups. */
export function answersMeetings(answers: Answers): boolean {
  return Object.keys(answers).some((key) => key.startsWith('meetings.') && key !== JOIN_MEETINGS_KEY);
}

/**
 * The opening line as it will be heard (PANT-3161): both names are the receptionist's name given at the
 * start, as a meeting fills them in when the receptionist has no character. Left as written without one.
 */
export function openingLinePreview(line: string, brand: string | undefined): string {
  const name = brand?.trim() ?? '';
  return name === '' ? line : renderOpeningLine(line, { receptionistName: name, answersFor: name });
}

export function invitationsStep(kept?: InvitationsAsk): CoreWizardStep {
  return {
    id: INVITATIONS_STEP_ID,
    title: 'Which events are invitations',
    // Says these screens are about meetings, not calls, and keeps the choice short (PANT-2746, f23, f38).
    help: [
      'This and the next screens are about online meetings the receptionist joins from your calendar;',
      'phone calls are not affected. Not sure? Keep the first choice. Events that are not invitations',
      'are ignored: not stored, logged or shown.',
    ].join('\n'),
    fields: [
      {
        name: INVITATIONS_SELECT_KEY,
        label: 'Events that are invitations',
        kind: 'choice',
        required: true,
        choices: [...MEETING_SELECT],
        default: kept?.select ?? ATTENDEE,
      },
    ],
  };
}

export function inviteAddressStep(kept?: InvitationsAsk): CoreWizardStep {
  return {
    id: INVITE_ADDRESS_STEP_ID,
    title: 'The address people invite',
    // Which address, in words (PANT-2746, f31).
    help: [
      'The email address you add as a guest to a meeting when you want the receptionist to join it.',
      'Use an address for the receptionist, not your own. If you have none yet, choose one you plan to use.',
      'Cardea checks the guest list for this address. It does not create a mailbox. Invite that address only',
      'to meetings you want the receptionist to join.',
    ].join('\n'),
    fields: [
      {
        name: INVITE_ADDRESS_KEY,
        label: 'Address invitations are sent to (for example desk@example.com)',
        kind: 'text',
        required: true,
        ...(kept?.invite_address === undefined ? {} : { default: kept.invite_address }),
      },
    ],
    check(answers) {
      const address = addressOf(answers[INVITE_ADDRESS_KEY]);
      return address.length <= 254 && MEETING_ADDRESS.test(address)
        ? undefined
        : `${INVITE_ADDRESS_KEY} must be an email address.`;
    },
  };
}

export function openingLineStep(kept?: InvitationsAsk, brand?: string): CoreWizardStep {
  const line = kept?.opening_line ?? DEFAULT_MEETING_OPENING_LINE;
  return {
    id: OPENING_LINE_STEP_ID,
    title: 'Opening line in meetings',
    help: [
      // What to do, not the regulation (PANT-2746, f33, f38).
      'The first words the receptionist says when it joins an online meeting; phone calls have their own greeting.',
      'Not sure? Keep the standard line: it says the receptionist is an AI, which the law asks for in some',
      'places, such as the EU. {name} and {answers_for} are filled in for you. What is being recorded is',
      'always said after this line.',
      // The line as it will be heard, the name filled in (PANT-3161).
      'Captions (default) use Meet text with no extra transcription cost. Google listening copies your Google model key and sends participant audio and the receptionist and company names to Gemini Transcribe Live (about US$0.009 per audio minute, check your plan). If unavailable, Meet captions take over.',
      'Both send words to your usual model under the same rules and reply charges. Voice runtime uses your configured voice provider and its rates.',
      `It will sound like: "${openingLinePreview(line, brand)}"`,
    ].join('\n'),
    fields: [
      {
        name: 'meetings.stt',
        label: 'How to listen in Google Meet',
        kind: 'choice',
        choices: [...MEETING_STT],
        labels: {
          captions: 'Meet captions',
          'stt.google': 'Google listening (copy Google model key)',
          voice_runtime: 'Configured voice runtime',
        },
        required: false,
        default: kept?.stt ?? 'captions',
      },
      {
        name: OPENING_LINE_KEY,
        label: 'Opening line',
        kind: 'text',
        required: false,
        default: line,
      },
    ],
    check(answers) {
      if (answers['meetings.stt'] !== undefined && !MEETING_STT.some((v) => v === answers['meetings.stt']))
        return 'Choose a listed way to listen.';
      const raw = answers[OPENING_LINE_KEY];
      if (raw === undefined || raw === '') return undefined;
      const line = typeof raw === 'string' ? raw.trim() : '';
      return line.length >= 1 && line.length <= MEETING_OPENING_LINE_MAX && SINGLE_LINE.test(line)
        ? undefined
        : `${OPENING_LINE_KEY} must be 1 to ${MEETING_OPENING_LINE_MAX} characters on one line.`;
    },
  };
}

/** What complete answers say, or undefined when these steps were not asked (no calendar was chosen). */
export function invitationsFrom(answers: Answers): InvitationsChoice | undefined {
  // No to meetings (PANT-3161): it joins none, whatever earlier answers on this screen said.
  if (answers[JOIN_MEETINGS_KEY] === false) return { join: false };
  const select = MEETING_SELECT.find((value) => value === answers[INVITATIONS_SELECT_KEY]);
  if (select === undefined) return undefined;
  const stt = MEETING_STT.find((v) => v === answers['meetings.stt']);
  const rawOpening = typeof answers[OPENING_LINE_KEY] === 'string' ? answers[OPENING_LINE_KEY].trim() : '';
  const opening_line = rawOpening !== '' && rawOpening !== DEFAULT_MEETING_OPENING_LINE ? rawOpening : undefined;
  const record_audio =
    typeof answers[MEETING_RECORD_AUDIO_KEY] === 'boolean' ? answers[MEETING_RECORD_AUDIO_KEY] : undefined;
  return {
    ...(answers[JOIN_MEETINGS_KEY] === true ? { join: true } : {}),
    ...(stt ? { stt } : {}),
    select,
    ...(asksForAddress(answers) ? { invite_address: addressOf(answers[INVITE_ADDRESS_KEY]) } : {}),
    ...(opening_line === undefined ? {} : { opening_line }),
    ...(record_audio === undefined ? {} : { record_audio }),
  };
}

/** Whether complete answers have the receptionist join meetings: invitations were answered and not with a no. */
export function joinsMeetings(answers: Answers): boolean {
  const invitations = invitationsFrom(answers);
  return invitations !== undefined && invitations.join !== false;
}
