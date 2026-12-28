// M5.71: after an erase the person's name, number and words are in no byte of the database files, while
// another connection (the running service) still has the database open.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { bytesUnder, call, interactions, NAME, PHONE, person, RARE_WORD, rig } from './support.js';

describe('contacts.forget leaves no bytes (M5.71)', () => {
  it('erased text leaves the files', async () => {
    const r = await rig();
    await person(r, { id: 'person-a', phone: PHONE, email: 'jordan@example.com' });
    await interactions(r, 'person-a', PHONE, 3);
    for (let n = 1; n <= 12; n++) await call(r, n, PHONE, { message: true, text: `${NAME} said ${RARE_WORD} ${n}` });

    const strings = [NAME, PHONE, PHONE.slice(1), RARE_WORD];
    const raw = () =>
      ['cardea.db', 'cardea.db-wal'].map((name) => readFileSync(join(r.dir, name)).toString('latin1')).join('');
    for (const text of strings) expect(raw().includes(text), text).toBe(true);

    const data = await r.open();
    await data.forget({ phone: PHONE }, { actor: 'operator', via: 'cli' });
    await data.close();

    for (const file of bytesUnder(r.dir)) {
      for (const text of strings) expect(file.text.includes(text), `${text} in ${file.path}`).toBe(false);
      expect(file.text.toLowerCase().includes(RARE_WORD), file.path).toBe(false);
    }
  });
});
