// A service that is killed (PANT-4247): what a receptionist's file holds at that moment is all that is left. The file
// is copied while the service runs, the service is then closed, which writes its good ending, and the copy is put
// back in its place: the next start finds exactly what a killed one leaves behind.
import { copyFileSync, rmSync } from 'node:fs';
import { openStore } from '../../src/store/sqlite.js';
import { receptionistDbPath } from '../store/fixtures.js';
import { SLUG } from '../support/fake-providers.js';
import type { CalendarHome } from './service-rig.js';

export async function kill(h: CalendarHome): Promise<void> {
  const file = receptionistDbPath(h.home, SLUG);
  const left = `${file}.killed`;
  const store = await openStore(file);
  await store.vacuumInto?.(left);
  await store.close();
  await h.started.shift()?.close();
  for (const end of ['', '-wal', '-shm']) rmSync(`${file}${end}`, { force: true });
  copyFileSync(left, file);
  rmSync(left);
}
