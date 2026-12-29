// The greeting one call opens with (PANT-3657): picked once, as the call is answered, and kept for that caller in the
// receptionist's own database until the call is recorded. Only the desk that answers a new call picks
// (`greetingForCall`); every other read of the call takes what it kept (`keptGreeting`), so the line that is spoken,
// the transcript and the model's copy are the same.
//
// Two calls at once from one number share the open pick. A withheld number is a new contact for each call, so its
// pick is for that call only. A call that was never recorded leaves its pick open for six hours.
import type { HomePath } from '../home/resolve.js';
import type { Store } from '../store/sqlite.js';
import { roleAudienceOf } from './audience.js';
import {
  type GreetingParts,
  type GreetingSetting,
  type PickedGreeting,
  pickGreeting,
  possibleGreetings,
} from './greetings.js';
import { assistantForCall, OPEN_PICK_MS, readGreetingList } from './store.js';

interface PickRow {
  assistant: string;
  line: string;
  parts_json: string;
  picked_at: number;
  open: number;
}

const SELECT = 'select assistant, line, parts_json, picked_at, open from greeting_picks where contact_id = ?';

export interface GreetingCall {
  /** Where each caller's pick is kept, with who calls; absent for a trial, whose pick is for that trial only. */
  kept?: { picks: Store; contactId: string } | undefined;
  random?: (() => number) | undefined;
  now?: number | undefined;
}

/**
 * The greeting assistant `slug` answers this call with, or undefined when its list gives none: today's line is then
 * said, and what an earlier call kept is forgotten, so no later read of this call finds it.
 */
export async function greetingForCall(
  home: HomePath,
  slug: string,
  to: GreetingSetting,
  call: GreetingCall = {},
): Promise<PickedGreeting | undefined> {
  const list = await readGreetingList(home, slug);
  const possible = list === undefined ? [] : possibleGreetings(list, to);
  const { kept, random } = call;
  if (kept === undefined) return list && pickGreeting(list, to, { random });
  const now = call.now ?? Date.now();
  const { picks, contactId } = kept;
  if (list === undefined || possible.length === 0) {
    if ((await picks.get(SELECT, [contactId])) !== undefined)
      await picks.run('delete from greeting_picks where contact_id = ?', [contactId]);
    return undefined;
  }
  // In one transaction, so two calls answered at the same moment read one pick.
  return picks.transaction(async (tx) => {
    const row = await tx.get<PickRow>(SELECT, [contactId]);
    const last = row === undefined ? undefined : (JSON.parse(row.parts_json) as GreetingParts);
    if (row?.open === 1 && row.assistant === slug && now - row.picked_at < OPEN_PICK_MS) {
      // A line switched off in the meantime is never said.
      const still = possible.find((one) => one.line === row.line);
      if (still !== undefined) return still;
    }
    const picked = pickGreeting(list, to, { last, random });
    if (picked === undefined) return undefined;
    await tx.run(
      `insert into greeting_picks (contact_id, assistant, line, parts_json, picked_at, open) values (?, ?, ?, ?, ?, 1)
       on conflict (contact_id) do update set assistant = excluded.assistant, line = excluded.line,
         parts_json = excluded.parts_json, picked_at = excluded.picked_at, open = 1`,
      [contactId, slug, picked.line, JSON.stringify(picked.parts), now],
    );
    return picked;
  });
}

/**
 * The greeting this caller's call was answered with, or undefined when it was today's line. A call from the same
 * number that was recorded meanwhile closes the pick and does not change it, so `open` is not asked for.
 */
export async function keptGreeting(picks: Store, contactId: string, now = Date.now()): Promise<string | undefined> {
  const row = await picks.get<PickRow>(SELECT, [contactId]);
  return row !== undefined && now - row.picked_at < OPEN_PICK_MS ? row.line : undefined;
}

/**
 * The greeting of whoever answers a meeting for `role`; `assistant` is the one the meeting names, if any. Only its
 * meeting lines are said there (PANT-3754); without a meeting hello, the meeting's own first words are.
 */
export async function greetingForMeeting(
  home: HomePath,
  role: string,
  assistant: string | undefined,
  names: Pick<GreetingSetting, 'receptionistName' | 'assistantName'>,
  call: GreetingCall,
): Promise<PickedGreeting | undefined> {
  const paired = await assistantForCall(home, role, assistant);
  const audience = paired?.pairing.audience ?? (await roleAudienceOf(home, role));
  return greetingForCall(home, paired?.assistant.slug ?? role, { ...names, audience, place: 'meeting' }, call);
}
