// `cardea booking ...`: thin wrappers over the booking operations (d4-booking-contract, D27).
import type { Command } from 'commander';
import { registerOperationCommand } from '../../operations/commander.js';
import {
  bookingApproveOperation,
  bookingCancelOperation,
  bookingListOperation,
  bookingRefuseOperation,
} from '../../operations/ops/booking.js';

const slug = { name: 'slug', field: 'slug', description: 'the receptionist' } as const;
const id = { name: 'id', field: 'id', description: 'the booking id, from cardea booking list' } as const;

export function registerCommands(program: Command): void {
  const group = bookingListOperation.name.split('.')[0] ?? 'bookings';
  const booking = program.command(group).description('List, approve, refuse and cancel booking requests.');
  registerOperationCommand(booking, bookingListOperation, { name: 'list', arguments: [slug] });
  registerOperationCommand(booking, bookingApproveOperation, {
    name: 'approve',
    arguments: [slug, id],
    options: [
      { flags: '--email <address>', field: 'email', description: 'the address to book with, if the request has none' },
    ],
  });
  registerOperationCommand(booking, bookingRefuseOperation, { name: 'refuse', arguments: [slug, id] });
  registerOperationCommand(booking, bookingCancelOperation, { name: 'cancel', arguments: [slug, id] });
}
