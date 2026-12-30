import type { Store } from '../store/sqlite.js';

export interface GuestDecision {
  id?: string;
  name: string;
  deny?: boolean;
  expect?: boolean;
}
export function guestConfirmation(slug: string, decision: GuestDecision) {
  const action = decision.expect ? 'Allow once' : decision.deny ? 'Deny' : 'Admit';
  return `${action} guest ${JSON.stringify(decision.name)} for ${slug} in ${decision.id ?? 'the only active meeting'}?`;
}

export function guestKey(name: string) {
  if (name.length > 200 || /[\p{Cc}\p{Cf}]/u.test(name)) return '';
  return name.normalize('NFC').trim().replace(/\s+/gu, ' ').toLowerCase();
}

// Match both the occurrence and the exact stored link. Never infer a booking from an invite title.
export async function bookedGuest(store: Store, link: string, start: string) {
  const matches = await store.all<{ attendee_name: string }>(
    "select attendee_name from booking_requests where state = 'booked' and meeting_url = ? and julianday(slot_start) = julianday(?) limit 2",
    [link, start],
  );
  return matches.length === 1 ? matches[0]?.attendee_name : undefined;
}

/** Whether this receptionist booked a meeting in this room: a booked request of its own holds the exact link. */
export async function bookedRoom(store: Pick<Store, 'get'>, link: string): Promise<boolean> {
  const row = await store.get<{ found: number }>(
    "select 1 as found from booking_requests where state = 'booked' and meeting_url = ? limit 1",
    [link],
  );
  return row !== undefined;
}

export interface Door {
  read(): Promise<string[] | null>;
  act(name: string, deny: boolean): Promise<boolean>;
}

export function admission(booked: () => Promise<string | undefined>, report: (name: string, waiting: boolean) => void) {
  let door: Door | undefined;
  let expected = '';
  let waiting = new Set<string>();
  let busy = false;
  // The stream has no journal. Refresh outstanding knocks for newly connected panels.
  let polls = 0;
  const update = (next: Set<string>) => {
    for (const name of waiting) if (!next.has(name)) report(name, false);
    for (const name of next) if (!waiting.has(name) || polls % 15 === 0) report(name, true);
    waiting = next;
  };
  return {
    async poll(current: Door) {
      if (busy) return;
      busy = true;
      try {
        door = current;
        const names = await current.read();
        polls++;
        // Check on a knock so cancellation and rescheduling invalidate the old grant.
        const attendee = names?.length ? guestKey((await booked().catch(() => undefined)) ?? '') : '';
        const next = new Set<string>();
        for (const name of names ?? []) {
          const key = guestKey(name);
          if (key && (key === attendee || key === expected) && names?.filter((n) => guestKey(n) === key).length === 1) {
            if (key === expected) expected = '';
            if (await current.act(name, false)) continue;
          }
          next.add(name);
        }
        update(next);
      } finally {
        busy = false;
      }
    },
    async decide(decision: GuestDecision) {
      const key = guestKey(decision.name);
      if (!key || !door || busy) return false;
      busy = true;
      try {
        const names = await door.read();
        if (!names) return false;
        const matches = names.filter((n) => guestKey(n) === key);
        if (decision.expect && !matches.length) {
          expected = key;
          return true;
        }
        const [name] = matches;
        if (matches.length !== 1 || !name || !(await door.act(name, !!decision.deny))) return false;
        if (expected === key) expected = '';
        update(new Set([...waiting].filter((n) => n !== name)));
        return true;
      } finally {
        busy = false;
      }
    },
  };
}
