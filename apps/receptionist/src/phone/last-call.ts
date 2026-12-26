// When somebody last called one of the install's numbers (PANT-3521). Calls from before numbers were told apart
// carry none; they count for a receptionist's number while it has only that one.
import type { HomePath } from '../home/resolve.js';
import { openReceptionistFile } from '../store/receptionist-store.js';
import type { Slug } from '../store/slug.js';

interface Line {
  e164: string;
  receptionist: Slug;
}

/** The last call to `line` that its receptionist answered, among `all` numbers of the install. */
export async function lastCallOn(
  home: HomePath,
  line: Line,
  all: readonly Line[],
): Promise<{ id: string; at: string } | undefined> {
  const only = all.filter((one) => one.receptionist === line.receptionist).length === 1;
  const file = await openReceptionistFile(home, line.receptionist);
  try {
    return await file.store.get<{ id: string; at: string }>(
      `select id, started_at as at from calls
       where line = ?${only ? " or (line is null and channel_id like 'channel.phone-%')" : ''}
       order by started_at desc limit 1`,
      [line.e164],
    );
  } finally {
    await file.close();
  }
}
