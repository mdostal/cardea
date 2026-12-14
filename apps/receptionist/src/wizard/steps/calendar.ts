// The wizard's invitation steps (j3-calendar-contract-ics, meetings plan 4.5, J3.131): which events of
// the calendar are invitations to this receptionist. Asked after the steps of whatever calendar adapter
// was chosen, so a new adapter gets the question with no wiring of its own. Both answers are protected
// settings: on an existing receptionist only a person at the prompt changes them.
import type { Answers } from '@cardea/conversation';
import {
  type InvitationsChoice,
  MEETING_ADDRESS,
  MEETING_SELECT,
  type MeetingSettings,
} from '../../settings/schema.js';
import type { CoreWizardStep } from '../plan.js';

export const INVITATIONS_STEP_ID = 'invitations';
export const INVITE_ADDRESS_STEP_ID = 'invite_address';

export const INVITATIONS_SELECT_KEY = 'meetings.select';
export const INVITE_ADDRESS_KEY = 'meetings.invite_address';

/** What an existing receptionist uses now; Enter keeps it. */
export type InvitationsAsk = Pick<MeetingSettings, 'select' | 'invite_address'>;

const [ATTENDEE, EVERY_EVENT] = MEETING_SELECT;

/** Lower case, as it is stored and compared. */
const addressOf = (value: Answers[string]): string => (typeof value === 'string' ? value.trim().toLowerCase() : '');

/** Whether only the events that invite one address count, so that the address has to be asked. */
export const asksForAddress = (answers: Answers): boolean => answers[INVITATIONS_SELECT_KEY] === ATTENDEE;

export function invitationsStep(kept?: InvitationsAsk): CoreWizardStep {
  return {
    id: INVITATIONS_STEP_ID,
    title: 'Which events are invitations',
    help: [
      `${ATTENDEE}: only events that invite an address you name next. Everything else on the calendar is`,
      'dropped when it is read: it is not stored, logged or shown.',
      `${EVERY_EVENT}: every event. Only for a calendar that belongs to the receptionist alone.`,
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
    help: 'The email address you and others add to a meeting to have the receptionist come.',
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

/** What complete answers say, or undefined when these steps were not asked (no calendar was chosen). */
export function invitationsFrom(answers: Answers): InvitationsChoice | undefined {
  const select = MEETING_SELECT.find((value) => value === answers[INVITATIONS_SELECT_KEY]);
  if (select === undefined) return undefined;
  return asksForAddress(answers) ? { select, invite_address: addressOf(answers[INVITE_ADDRESS_KEY]) } : { select };
}
