// `cardea booking ...`: thin wrappers over the booking operations (d4-booking-contract, D27, PANT-2718).
import { type Command, InvalidArgumentError } from 'commander';
import { parseYesNo, registerOperationCommand } from '../../operations/commander.js';
import {
  bookingApproveOperation,
  bookingCancelOperation,
  bookingCreateOperation,
  bookingListOperation,
  bookingRefuseOperation,
  bookingRescheduleOperation,
  briefRefreshOperation,
  briefShowOperation,
} from '../../operations/ops/booking.js';

const slug = { name: 'slug', field: 'slug', description: 'the receptionist' } as const;
const id = { name: 'id', field: 'id', description: 'the booking id, from cardea booking list' } as const;

/** `--attendee "Name <name@example.com>"`, repeatable: the first is the main attendee. */
export function parseAttendee(value: string, previous: unknown): { name: string; email: string }[] {
  const match = /^\s*(.+?)\s*<\s*([^<>\s]+)\s*>\s*$/.exec(value);
  if (!match?.[1] || !match[2]) {
    throw new InvalidArgumentError(`write it as "Name <address>", not ${JSON.stringify(value)}`);
  }
  const list = Array.isArray(previous) ? (previous as { name: string; email: string }[]) : [];
  return [...list, { name: match[1], email: match[2] }];
}

export function registerCommands(program: Command): void {
  const brief = program.command('brief').description('Operator research on a booked meeting.');
  registerOperationCommand(brief, briefShowOperation, { envelopeJson: true, name: 'show', arguments: [slug, id] });
  registerOperationCommand(brief, briefRefreshOperation, {
    envelopeJson: true,
    name: 'refresh',
    arguments: [slug, id],
  });
  const group = bookingListOperation.name.split('.')[0] ?? 'bookings';
  const booking = program
    .command(group)
    .description('List, create, approve, refuse, move and cancel booking requests and meetings.');
  registerOperationCommand(booking, bookingListOperation, { name: 'list', arguments: [slug] });
  registerOperationCommand(booking, bookingCreateOperation, {
    name: 'create',
    arguments: [slug],
    options: [
      { flags: '--title <text>', field: 'title', description: 'the meeting title' },
      { flags: '--start <time>', field: 'start', description: 'the start, e.g. 2027-01-05T15:00:00Z' },
      { flags: '--end <time>', field: 'end', description: 'the end; without it the event type sets the length' },
      { flags: '--event-type <id>', field: 'event_type', description: 'the event type (default booking.event_type)' },
      {
        flags: '--attendee <who>',
        field: 'attendees',
        description: 'an attendee as "Name <address>"; repeat it, the first is the main attendee',
        parse: parseAttendee,
      },
      { flags: '--note <text>', field: 'note', description: 'the invitation description' },
      {
        flags: '--meeting-link <yes|no>',
        field: 'meeting_link',
        description: 'add a video meeting link (default booking.meet_link)',
        parse: parseYesNo,
      },
      {
        flags: '--setup-link',
        field: 'setup_link',
        description: "booked on a setup link: the attendee's first one is the setup call",
      },
      {
        flags: '--over-busy',
        field: 'over_busy',
        description:
          "book over a busy time on the receptionist's own calendar; without it a busy time is held and named",
      },
    ],
  });
  registerOperationCommand(booking, bookingApproveOperation, {
    name: 'approve',
    arguments: [slug, id],
    options: [
      { flags: '--email <address>', field: 'email', description: 'the address to book with, if the request has none' },
      {
        flags: '--over-busy',
        field: 'over_busy',
        description:
          "book over a busy time on the receptionist's own calendar; without it a busy time is held and named",
      },
    ],
  });
  registerOperationCommand(booking, bookingRefuseOperation, { name: 'refuse', arguments: [slug, id] });
  registerOperationCommand(booking, bookingRescheduleOperation, {
    name: 'reschedule',
    arguments: [slug, id],
    options: [
      { flags: '--start <time>', field: 'start', description: 'the new start, e.g. 2027-01-05T15:00:00Z' },
      { flags: '--end <time>', field: 'end', description: 'the new end; without it the event type sets the length' },
    ],
  });
  registerOperationCommand(booking, bookingCancelOperation, { name: 'cancel', arguments: [slug, id] });
}
