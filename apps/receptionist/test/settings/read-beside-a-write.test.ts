// The running service reads each receptionist's settings every few seconds for its text channels. That
// read must work while a live call is writing to the same file, and must never be what a call waits for.
import { expect, it } from 'vitest';
import { readSettings } from '../../src/settings/service.js';
import { RECEPTIONIST_APPLICATION_ID, readReceptionistFile } from '../../src/store/receptionist-store.js';
import { openStore } from '../../src/store/sqlite.js';
import { receptionistDbPath, slug } from '../store/fixtures.js';
import { settingsHome } from './helpers.js';

it('settings are read while another connection holds the write lock, and the read cannot write', async () => {
  const h = await settingsHome();
  const studio = slug('studio');
  const call = await openStore(receptionistDbPath(h.home, 'studio'), { applicationId: RECEPTIONIST_APPLICATION_ID });
  try {
    await call.transaction(async (tx) => {
      await tx.run("insert into meta (key, value) values ('a_call', 'writing')");
      const read = await readReceptionistFile(h.home, studio, readSettings);
      expect(read.document.level).toBe('basic');
    });
    await expect(
      readReceptionistFile(h.home, studio, (store) => store.run("delete from meta where key = 'a_call'")),
    ).rejects.toThrow(/readonly/);
  } finally {
    await call.close();
  }
});
