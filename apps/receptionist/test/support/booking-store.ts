// A receptionist database with the shipped migrations, and the booking records in it.
import { type BookingStore, openBookingStore } from '../../src/booking/index.js';
import { migrate } from '../../src/store/migrate.js';
import { RECEPTIONIST_MIGRATIONS } from '../../src/store/receptionist-store.js';
import { openStore, type Store } from '../../src/store/sqlite.js';

export async function bookingDb(): Promise<{ db: Store; store: BookingStore }> {
  const db = await openStore(':memory:');
  await migrate(db, RECEPTIONIST_MIGRATIONS);
  return { db, store: await openBookingStore(db) };
}
