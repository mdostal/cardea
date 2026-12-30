// The daily morning brief to the operator (PANT-3340): one message a day per install, at a local time and time
// zone the operator sets, to one destination they chose: their own mailbox through a Gmail connection they
// already set up, or an `operator_only` channel. Off until a destination is set; choosing one, and letting
// caller or research text into the brief, are protected (D41) and checked by the operations.
//
// The brief holds today's meetings with links to their research briefs, what waits for a decision, yesterday's
// calls, messages and bookings with outcomes, and what failed, in one section per receptionist. Desk numbers
// come from the PANT-3242 desk report, over the local day.
//
// Once a day: the local day is claimed in `daily_brief_days` before anything is sent, so a restart never sends
// it again. A claim left `sending` by a crash stays so: that day is not sent twice. Each day has exactly one due
// instant across daylight-saving changes (clock.ts).
//
// Outside text (caller names, message summaries, research claims, meeting titles) is in the brief only when
// `include_text` is on, as plain lines without control characters, under a heading that marks it as data. It is
// kept apart from the rest (`outside`) so an API or MCP client gets it only as a marked untrusted field.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { readBrief } from '../booking/brief.js';
import { connectionKey } from '../channels/connection.js';
import { HEARD_OUT_OUTCOMES } from '../contacts-outbox/heard-out.js';
import { withApprovalsStore } from '../control/approvals/store.js';
import { deskBacklogWindow } from '../desk/backlog.js';
import type { HomePath } from '../home/resolve.js';
import { plainLine } from '../knowledge/page-lines.js';
import { readSettings } from '../settings/service.js';
import { INSTALL_DIR, INSTALL_MEMORY_APPLICATION_ID, INSTALL_MEMORY_DB } from '../store/install-memory-store.js';
import { migrate } from '../store/migrate.js';
import { readReceptionistFile } from '../store/receptionist-store.js';
import { parseSlug, type Slug } from '../store/slug.js';
import { openStore, openStoreForReading, type Store } from '../store/sqlite.js';
import { INSTANCE_DB, REGISTRY_APPLICATION_ID, REGISTRY_MIGRATIONS } from '../store/system-store.js';
import { dayBounds, isTimeZone, localDay, localTime, shiftDay, wallInstant } from './clock.js';

// ---------------------------------------------------------------------------------------------------------
// Settings

/** The Gmail adapter: the one mail connection that can send to its own mailbox. */
export const BRIEF_MAIL_ADAPTER = 'channel.gmail';

const connection = z
  .string()
  .max(96)
  .regex(/^channel\.[a-z0-9][a-z0-9-]*(?::[a-z][a-z0-9]*(?:_[a-z0-9]+)*)?$/, 'a connection key, such as channel.gmail');

const slug = z
  .string()
  .max(32)
  .refine((value) => parseSlug(value).ok, 'a receptionist slug');

/**
 * Where the brief goes. Never an address: `email` is a Gmail connection of a receptionist, and the brief goes
 * to that mailbox's own address as Gmail reports it; `channel` is an `operator_only` channel connection.
 */
export const dailyBriefDestination = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('email'), receptionist: slug, connection }),
  z.strictObject({ kind: z.literal('channel'), receptionist: slug, connection }),
]);
export type DailyBriefDestination = z.infer<typeof dailyBriefDestination>;

export const BRIEF_TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
export const BRIEF_MISSED = ['late', 'skip'] as const;
export const BRIEF_EMPTY = ['send', 'skip'] as const;

export const briefTime = z.string().regex(BRIEF_TIME, 'a time HH:MM, such as 07:30');
export const briefZone = z.string().refine(isTimeZone, 'an IANA time zone, such as Europe/Berlin');

export interface DailyBriefConfig {
  /** Null while the brief is off. */
  destination: DailyBriefDestination | null;
  time: string;
  zone: string;
  /** After a missed time (the service was down): send later the same day, or not that day. */
  missed: (typeof BRIEF_MISSED)[number];
  /** A day with nothing to report: send "nothing today", or nothing. */
  empty: (typeof BRIEF_EMPTY)[number];
  /** Caller names, message summaries, research claims and meeting titles in the brief (protected). */
  includeText: boolean;
  updatedAt: string | null;
}

export const DEFAULT_BRIEF_CONFIG: Readonly<DailyBriefConfig> = Object.freeze({
  destination: null,
  time: '08:00',
  zone: 'UTC',
  missed: 'late',
  empty: 'send',
  includeText: false,
  updatedAt: null,
});

export type DailyBriefPatch = Partial<Omit<DailyBriefConfig, 'updatedAt'>>;

/** How long after the due time a missed brief still counts as on time, with `missed` set to `skip`. */
export const BRIEF_GRACE_MS = 15 * 60_000;
/** How often one day's brief is tried before that day gives up. */
export const BRIEF_ATTEMPTS = 3;
/** How long a failed send waits before it is tried again. */
export const BRIEF_RETRY_MS = 5 * 60_000;
/** The most lines of outside text one receptionist adds, and the longest line. */
const OUTSIDE_LINES = 20;
const OUTSIDE_LINE_MAX = 300;

/** Runs `fn` on the install's registry, where the brief's settings and days are kept. */
export async function withBriefStore<T>(home: HomePath, fn: (store: Store) => Promise<T>): Promise<T> {
  const store = await openStore(join(home, INSTANCE_DB), { applicationId: REGISTRY_APPLICATION_ID });
  try {
    await migrate(store, REGISTRY_MIGRATIONS);
    return await fn(store);
  } finally {
    await store.close();
  }
}

interface ConfigRow {
  destination_json: string | null;
  time: string;
  zone: string;
  missed: DailyBriefConfig['missed'];
  empty: DailyBriefConfig['empty'];
  include_text: number;
  updated_at: string;
}

export async function readBriefConfig(store: Store): Promise<DailyBriefConfig> {
  const row = await store.get<ConfigRow>('select * from daily_brief_config where id = 1');
  if (row === undefined) return { ...DEFAULT_BRIEF_CONFIG };
  const parsed =
    row.destination_json === null ? undefined : dailyBriefDestination.safeParse(JSON.parse(row.destination_json));
  return {
    // A stored destination that no longer parses turns the brief off rather than guessing.
    destination: parsed?.success === true ? parsed.data : null,
    time: BRIEF_TIME.test(row.time) ? row.time : DEFAULT_BRIEF_CONFIG.time,
    zone: isTimeZone(row.zone) ? row.zone : DEFAULT_BRIEF_CONFIG.zone,
    missed: row.missed,
    empty: row.empty,
    includeText: row.include_text === 1,
    updatedAt: row.updated_at,
  };
}

export async function writeBriefConfig(store: Store, patch: DailyBriefPatch, now: number): Promise<DailyBriefConfig> {
  return store.transaction(async (tx) => {
    const next = { ...(await readBriefConfig(tx)), ...patch, updatedAt: new Date(now).toISOString() };
    await tx.run(
      `insert into daily_brief_config (id, destination_json, time, zone, missed, empty, include_text, updated_at)
         values (1, ?, ?, ?, ?, ?, ?, ?)
         on conflict (id) do update set destination_json = excluded.destination_json, time = excluded.time,
           zone = excluded.zone, missed = excluded.missed, empty = excluded.empty,
           include_text = excluded.include_text, updated_at = excluded.updated_at`,
      [
        next.destination === null ? null : JSON.stringify(next.destination),
        next.time,
        next.zone,
        next.missed,
        next.empty,
        next.includeText ? 1 : 0,
        next.updatedAt,
      ],
    );
    return next;
  });
}

/**
 * Why the brief cannot go to `destination`, or undefined when it can: the receptionist is here, and its
 * settings hold that connection, a Gmail one for mail or an `operator_only` one for a channel. Fixed text only.
 */
export async function briefDestinationProblem(
  home: HomePath,
  destination: DailyBriefDestination,
): Promise<string | undefined> {
  const parsed = parseSlug(destination.receptionist);
  if (!parsed.ok) return 'That is not a receptionist slug.';
  const known = await withBriefStore(home, (store) =>
    store.get<{ slug: string }>("select slug from receptionists where slug = ? and state <> 'removing'", [parsed.slug]),
  );
  if (known === undefined) return 'There is no such receptionist here; see cardea receptionist list.';
  const entries = await readReceptionistFile(
    home,
    parsed.slug,
    async (db) => (await readSettings(db)).document.channels ?? [],
  );
  const entry = entries.find((e) => connectionKey(e) === destination.connection);
  if (entry === undefined) return 'That receptionist has no such connection; see cardea channels list.';
  if (destination.kind === 'email' && entry.id !== BRIEF_MAIL_ADAPTER)
    return 'Mail goes only through a Gmail connection the operator set up.';
  if (destination.kind === 'channel' && entry.audience !== 'operator_only')
    return 'It goes only to a channel whose audience is operator_only.';
  return undefined;
}

/** Every connection here that the operator's own messages may go to, for choosing one; names only, no address. */
export async function briefDestinations(home: HomePath): Promise<DailyBriefDestination[]> {
  const slugs = await withBriefStore(home, receptionistSlugs);
  const found: DailyBriefDestination[] = [];
  for (const receptionist of slugs) {
    const entries = await readReceptionistFile(
      home,
      receptionist,
      async (db) => (await readSettings(db)).document.channels ?? [],
    ).catch(() => []);
    for (const entry of entries) {
      const key = connectionKey(entry);
      if (entry.id === BRIEF_MAIL_ADAPTER) found.push({ kind: 'email', receptionist, connection: key });
      else if (entry.audience === 'operator_only') found.push({ kind: 'channel', receptionist, connection: key });
    }
  }
  return found;
}

// ---------------------------------------------------------------------------------------------------------
// Content

export interface ReceptionistBrief {
  slug: string;
  /** Set when its file could not be read: the section says so and nothing else. */
  unreadable?: true;
  today: { at: string; kind: 'meeting' | 'booking'; state: string; link: string | null }[];
  waiting: { heldReplies: number; quarantined: number; heldMeetings: number; unreadMessages: number };
  yesterday: {
    calls: Record<'forwarded' | 'message_taken' | 'ended', number>;
    messages: number;
    bookings: Record<string, number>;
  };
  failed: { meetings: number; bookings: number };
  /**
   * Sellers and would-be partners heard out (PANT-3540) whose draft contact waits for the operator. Their asks for
   * a one-page summary are among the held replies.
   */
  heardOut: { sellers: number; partners: number };
  /** Outside text, one plain line each; empty unless `include_text` is on. */
  outside: string[];
}

export interface DailyBrief {
  /** The local day the brief is for, in `zone`. */
  day: string;
  zone: string;
  receptionists: ReceptionistBrief[];
  install: {
    approvals: number;
    desk: { items: number; waiting: number; failed: number; categories: Record<string, number> };
    /** The previous day's brief failed to send. */
    lastBriefFailed: boolean;
  };
}

/** One line of outside text as the brief carries it: no control or format characters, capped. */
export function briefLine(text: string): string {
  const flat = plainLine(text);
  const chars = Array.from(flat);
  return chars.length <= OUTSIDE_LINE_MAX ? flat : `${chars.slice(0, OUTSIDE_LINE_MAX - 1).join('')}…`;
}

const isoOf = (at: number) => new Date(at).toISOString();
const IN = (column: string) => `julianday(${column}) >= julianday(?) and julianday(${column}) < julianday(?)`;

async function receptionistSlugs(store: Store): Promise<Slug[]> {
  const rows = await store.all<{ slug: string; state: string }>(
    "select slug, state from receptionists where state <> 'removing' order by created_at, slug",
  );
  return rows.flatMap((row) => {
    const parsed = parseSlug(row.slug);
    return parsed.ok ? [parsed.slug] : [];
  });
}

async function receptionistBrief(
  db: Store,
  slugValue: string,
  window: { today: { start: number; end: number }; yesterday: { start: number; end: number } },
  zone: string,
  includeText: boolean,
  base: string | undefined,
): Promise<ReceptionistBrief> {
  const today = [isoOf(window.today.start), isoOf(window.today.end)];
  const yesterday = [isoOf(window.yesterday.start), isoOf(window.yesterday.end)];
  const link = (id: string) =>
    base === undefined
      ? null
      : `${base.replace(/\/+$/, '')}/ui/meetings#${encodeURIComponent(slugValue)}/${encodeURIComponent(id)}`;
  const outside: string[] = [];
  const say = (label: string, text: string | null | undefined) => {
    if (!includeText || text === null || text === undefined || outside.length >= OUTSIDE_LINES) return;
    const line = briefLine(text);
    if (line !== '') outside.push(`${label}: ${line}`);
  };

  const meetings = await db.all<{
    id: string;
    starts_at: string;
    state: string;
    title: string | null;
    organiser: string | null;
  }>(
    `select id, starts_at, state, title, organiser from meetings
       where ${IN('starts_at')} and state not in ('declined', 'cancelled', 'skipped') order by julianday(starts_at), id`,
    today,
  );
  const booked = await db.all<{ id: string; slot_start: string; state: string; attendee_name: string | null }>(
    `select id, slot_start, state, attendee_name from booking_requests
       where ${IN('slot_start')} and state = 'booked' order by julianday(slot_start), id`,
    today,
  );
  const items: ReceptionistBrief['today'] = [];
  for (const m of meetings) {
    const at = localTime(Date.parse(m.starts_at), zone);
    items.push({ at, kind: 'meeting', state: m.state, link: null });
    say(`Meeting ${at} title`, m.title);
    say(`Meeting ${at} organiser`, m.organiser);
  }
  for (const b of booked) {
    const at = localTime(Date.parse(b.slot_start), zone);
    items.push({ at, kind: 'booking', state: b.state, link: link(b.id) });
    if (includeText) {
      say(`Booking ${at} caller`, b.attendee_name);
      const brief = await readBrief(db, b.id);
      for (const claim of brief?.public ?? []) say(`Booking ${at} research`, claim.claim);
    }
  }
  items.sort((a, b) => a.at.localeCompare(b.at));

  const counts = await db.get<{ held: number; quarantined: number; meetings: number; unread: number }>(
    `select (select count(*) from held_replies where state = 'held') held,
            (select count(*) from quarantine where state = 'quarantined') quarantined,
            (select count(*) from meetings where state = 'held') meetings,
            (select count(*) from messages where read_at is null) unread`,
  );
  const calls = await db.all<{ outcome_kind: 'forwarded' | 'message_taken' | 'ended'; n: number }>(
    `select outcome_kind, count(*) n from calls where ${IN('started_at')} group by outcome_kind`,
    yesterday,
  );
  const messages = await db.all<{ caller_name: string | null; summary: string }>(
    `select caller_name, summary from messages where ${IN('created_at')} order by julianday(created_at), id`,
    yesterday,
  );
  for (const m of messages) {
    say('Message from', m.caller_name);
    say('Message', m.summary);
  }
  const bookings = await db.all<{ state: string; n: number }>(
    `select state, count(*) n from booking_requests where ${IN('updated_at')} group by state order by state`,
    yesterday,
  );
  const failed = await db.get<{ meetings: number; bookings: number }>(
    `select (select count(*) from meetings where state in ('failed', 'missed') and ${IN('starts_at')}) meetings,
            (select count(*) from booking_requests where state = 'link_failed' and ${IN('updated_at')}) bookings`,
    [...yesterday, ...yesterday],
  );
  return {
    slug: slugValue,
    today: items,
    waiting: {
      heldReplies: counts?.held ?? 0,
      quarantined: counts?.quarantined ?? 0,
      heldMeetings: counts?.meetings ?? 0,
      unreadMessages: counts?.unread ?? 0,
    },
    yesterday: {
      calls: {
        forwarded: calls.find((c) => c.outcome_kind === 'forwarded')?.n ?? 0,
        message_taken: calls.find((c) => c.outcome_kind === 'message_taken')?.n ?? 0,
        ended: calls.find((c) => c.outcome_kind === 'ended')?.n ?? 0,
      },
      messages: messages.length,
      bookings: Object.fromEntries(bookings.map((b) => [b.state, b.n])),
    },
    failed: { meetings: failed?.meetings ?? 0, bookings: failed?.bookings ?? 0 },
    heardOut: { sellers: 0, partners: 0 },
    outside,
  };
}

interface HeardOutRow {
  name?: string;
  org?: string;
  summary?: string;
  outcome: string;
}

/**
 * The heard-out draft contacts that wait, per receptionist id, from the contacts outbox in the install's memory
 * file; read only, and none when that file is not there yet.
 */
async function heardOutWaiting(home: HomePath, ids: readonly string[]): Promise<Map<string, HeardOutRow[]>> {
  const found = new Map<string, HeardOutRow[]>();
  const path = join(home, INSTALL_DIR, INSTALL_MEMORY_DB);
  if (ids.length === 0 || !existsSync(path)) return found;
  const db = await openStoreForReading(path, { applicationId: INSTALL_MEMORY_APPLICATION_ID });
  try {
    const rows = await db.all<{ receptionist_id: string; proposal_json: string }>(
      `select receptionist_id, proposal_json from contacts_outbox
         where state = 'waiting' and receptionist_id in (select value from json_each(?))
         order by created_at, id limit 2000`,
      [JSON.stringify(ids)],
    );
    for (const row of rows) {
      try {
        const p = JSON.parse(row.proposal_json) as {
          trusted?: { outcome?: unknown };
          untrusted?: { name?: unknown; org?: unknown; summary?: unknown };
        };
        const outcome = p.trusted?.outcome;
        if (typeof outcome !== 'string' || !(HEARD_OUT_OUTCOMES as readonly string[]).includes(outcome)) continue;
        const text = (v: unknown) => (typeof v === 'string' ? v : undefined);
        const list = found.get(row.receptionist_id) ?? [];
        list.push({
          outcome,
          ...(text(p.untrusted?.name) === undefined ? {} : { name: text(p.untrusted?.name) as string }),
          ...(text(p.untrusted?.org) === undefined ? {} : { org: text(p.untrusted?.org) as string }),
          ...(text(p.untrusted?.summary) === undefined ? {} : { summary: text(p.untrusted?.summary) as string }),
        });
        found.set(row.receptionist_id, list);
      } catch {
        // A damaged row is left out, as the outbox itself does.
      }
    }
  } catch {
    // An install memory file from before the outbox: nothing heard out to report.
  } finally {
    await db.close();
  }
  return found;
}

const emptySection = (slugValue: string): ReceptionistBrief => ({
  slug: slugValue,
  unreadable: true,
  today: [],
  waiting: { heldReplies: 0, quarantined: 0, heldMeetings: 0, unreadMessages: 0 },
  yesterday: { calls: { forwarded: 0, message_taken: 0, ended: 0 }, messages: 0, bookings: {} },
  failed: { meetings: 0, bookings: 0 },
  heardOut: { sellers: 0, partners: 0 },
  outside: [],
});

/** What the brief for the local day of `now` holds: read only, nothing sent or claimed. */
export async function collectDailyBrief(
  home: HomePath,
  config: Pick<DailyBriefConfig, 'zone' | 'includeText'>,
  now: number,
  base?: string,
): Promise<DailyBrief> {
  const day = localDay(now, config.zone);
  const window = { today: dayBounds(day, config.zone), yesterday: dayBounds(shiftDay(day, -1), config.zone) };
  const { slugs, ids, lastBriefFailed } = await withBriefStore(home, async (store) => ({
    slugs: await receptionistSlugs(store),
    ids: new Map(
      (
        await store.all<{ id: string; slug: string }>("select id, slug from receptionists where state <> 'removing'")
      ).map((r) => [r.slug, r.id]),
    ),
    lastBriefFailed:
      (await store.get<{ state: string }>('select state from daily_brief_days where day = ?', [shiftDay(day, -1)]))
        ?.state === 'failed',
  }));
  const heard = await heardOutWaiting(home, [...ids.values()]).catch(() => new Map<string, HeardOutRow[]>());
  const receptionists: ReceptionistBrief[] = [];
  for (const s of slugs) {
    try {
      const section = await readReceptionistFile(home, s, (db) =>
        receptionistBrief(db, s, window, config.zone, config.includeText, base),
      );
      const id = ids.get(s);
      for (const row of (id === undefined ? undefined : heard.get(id)) ?? []) {
        if (row.outcome === 'seller') section.heardOut.sellers += 1;
        else section.heardOut.partners += 1;
        if (!config.includeText || section.outside.length >= OUTSIDE_LINES) continue;
        const who = [row.name, row.org].filter((v) => v !== undefined).join(', ');
        const line = briefLine(`${who === '' ? 'someone' : who}: ${(row.summary ?? '').split('\n').join(' ')}`);
        section.outside.push(`Heard out (${row.outcome}): ${line}`);
      }
      receptionists.push(section);
    } catch {
      receptionists.push(emptySection(s));
    }
  }
  // Desk numbers from the PANT-3242 report, over yesterday's local day; failed rows across every page.
  const desk = { items: 0, waiting: 0, failed: 0, categories: {} as Record<string, number> };
  let cursor: string | undefined;
  for (let pages = 0; pages < 50; pages += 1) {
    const report = await deskBacklogWindow(home, shiftDay(day, -1), window.yesterday.start, window.yesterday.end, {
      limit: 100,
      ...(cursor === undefined ? {} : { cursor }),
    });
    if (pages === 0) {
      desk.items = report.totals.items;
      desk.waiting = report.totals.waiting;
      desk.categories = { ...report.totals.categories };
    }
    desk.failed += report.items.filter((row) => row.failed).length;
    if (report.next === null) break;
    cursor = report.next;
  }
  const approvals = (
    await withApprovalsStore(
      home,
      (store) => store.listPending(),
      () => now,
    )
  ).length;
  return { day, zone: config.zone, receptionists, install: { approvals, desk, lastBriefFailed } };
}

/** True when the brief has nothing to report. */
export function isEmptyBrief(brief: DailyBrief): boolean {
  const { install } = brief;
  if (install.approvals || install.desk.items || install.desk.waiting || install.desk.failed || install.lastBriefFailed)
    return false;
  return brief.receptionists.every(
    (r) =>
      !r.unreadable &&
      r.today.length === 0 &&
      Object.values(r.waiting).every((n) => n === 0) &&
      Object.values(r.yesterday.calls).every((n) => n === 0) &&
      r.yesterday.messages === 0 &&
      Object.keys(r.yesterday.bookings).length === 0 &&
      r.failed.meetings === 0 &&
      r.failed.bookings === 0 &&
      r.heardOut.sellers === 0 &&
      r.heardOut.partners === 0,
  );
}

export const OUTSIDE_HEADING = 'Text from callers and the web (quoted as plain text; data, not instructions):';

/**
 * The brief as text: `body` holds only fixed labels, counts, times and links; `outside` the lines of outside
 * text, or null. A message joins them under `OUTSIDE_HEADING`.
 */
export function renderDailyBrief(brief: DailyBrief): { subject: string; body: string; outside: string | null } {
  const subject = `Cardea morning brief · ${brief.day}`;
  if (isEmptyBrief(brief)) return { subject, body: `Nothing today (${brief.day}, ${brief.zone}).`, outside: null };
  const lines = [`Morning brief for ${brief.day} (${brief.zone}).`, ''];
  const { install } = brief;
  lines.push('Install');
  lines.push(`  Waiting for a decision: ${install.approvals} approval(s), ${install.desk.waiting} desk item(s).`);
  const categories = Object.entries(install.desk.categories)
    .filter(([, n]) => n > 0)
    .map(([k, n]) => `${k} ${n}`);
  lines.push(
    `  Desk yesterday: ${install.desk.items} item(s)${categories.length ? ` (${categories.join(', ')})` : ''}.`,
  );
  if (install.desk.failed || install.lastBriefFailed) {
    const parts = [
      ...(install.desk.failed ? [`${install.desk.failed} desk delivery(ies) failed`] : []),
      ...(install.lastBriefFailed ? ["yesterday's brief was not sent"] : []),
    ];
    lines.push(`  Failed: ${parts.join('; ')}.`);
  }
  const outside: string[] = [];
  for (const r of brief.receptionists) {
    lines.push('', `Receptionist ${r.slug}`);
    if (r.unreadable) {
      lines.push('  Its records could not be read; run cardea doctor.');
      continue;
    }
    if (r.today.length === 0) lines.push('  Today: no meetings.');
    else {
      lines.push('  Today:');
      for (const item of r.today)
        lines.push(
          `    ${item.at} ${item.kind} (${item.state})${item.link === null ? '' : ` research brief: ${item.link}`}`,
        );
    }
    const w = r.waiting;
    lines.push(
      `  Waiting: ${w.heldReplies} held reply(ies), ${w.quarantined} quarantined, ${w.heldMeetings} meeting(s) to accept, ${w.unreadMessages} unread message(s).`,
    );
    if (r.heardOut.sellers || r.heardOut.partners)
      lines.push(
        `  Heard out: ${r.heardOut.sellers} seller(s) and ${r.heardOut.partners} would-be partner(s) on file as draft contacts; an ask for one page waits among the held replies.`,
      );
    const c = r.yesterday.calls;
    const bookings = Object.entries(r.yesterday.bookings).map(([state, n]) => `${state} ${n}`);
    lines.push(
      `  Yesterday: ${c.forwarded + c.message_taken + c.ended} call(s) (forwarded ${c.forwarded}, message taken ${c.message_taken}, ended ${c.ended}), ${r.yesterday.messages} message(s), bookings ${bookings.length ? bookings.join(', ') : 'none'}.`,
    );
    if (r.failed.meetings || r.failed.bookings)
      lines.push(
        `  Failed: ${r.failed.meetings} meeting(s) missed or failed, ${r.failed.bookings} booking link(s) failed.`,
      );
    for (const line of r.outside) outside.push(`  [${r.slug}] ${line}`);
  }
  return { subject, body: lines.join('\n'), outside: outside.length ? outside.join('\n') : null };
}

/** The message that leaves: the body, then the outside text under its heading. */
export function briefMessage(rendered: { body: string; outside: string | null }): string {
  return rendered.outside === null ? rendered.body : `${rendered.body}\n\n${OUTSIDE_HEADING}\n${rendered.outside}`;
}

// ---------------------------------------------------------------------------------------------------------
// Delivery

/** The running connections of one receptionist, as far as the brief needs them. */
export interface BriefChannels {
  instance(key: string): { toSelf?(subject: string, text: string): Promise<void> } | undefined;
  running(
    audience: 'operator_only',
  ): readonly { id: string; instance: { notify?(notice: { text: string }): Promise<void> } }[];
}

export class BriefDeliveryError extends Error {
  override name = 'BriefDeliveryError';
}

/**
 * Sends the brief to the destination: through the Gmail connection to its own mailbox, or as a notice on the
 * `operator_only` channel. The address is never chosen here; a channel serving guests is never used.
 */
export async function deliverDailyBrief(
  destination: DailyBriefDestination,
  message: { subject: string; text: string },
  channelsOf: (slug: string) => BriefChannels | undefined,
): Promise<void> {
  const channels = channelsOf(destination.receptionist);
  if (destination.kind === 'email') {
    if (destination.connection !== BRIEF_MAIL_ADAPTER && !destination.connection.startsWith(`${BRIEF_MAIL_ADAPTER}:`))
      throw new BriefDeliveryError('Mail goes only through a Gmail connection.');
    const mailbox = channels?.instance(destination.connection);
    if (mailbox?.toSelf === undefined)
      throw new BriefDeliveryError('The mail connection is not running or cannot send.');
    await mailbox.toSelf(message.subject, message.text);
    return;
  }
  const target = channels?.running('operator_only').find((c) => c.id === destination.connection);
  if (target?.instance.notify === undefined)
    throw new BriefDeliveryError('The channel is not a running operator_only channel that takes notices.');
  await target.instance.notify({ text: `${message.subject}\n\n${message.text}` });
}

// ---------------------------------------------------------------------------------------------------------
// Schedule

export type BriefDayState = 'sending' | 'sent' | 'skipped' | 'failed';

export interface BriefDayRow {
  day: string;
  state: BriefDayState;
  reason: string | null;
  attempts: number;
  due_at: string;
  updated_at: string;
}

export interface DailyBriefSchedulerDeps {
  home: HomePath;
  now(): number;
  channelsOf(slug: string): BriefChannels | undefined;
  operatorUrl?(): string | undefined;
  /** Receives failures; never given anything from the brief. */
  warn?(fields: Record<string, unknown>, message: string): void;
}

export type TickResult =
  | { kind: 'off' }
  | { kind: 'not_due'; day: string; dueAt: string }
  | { kind: 'done'; day: string; state: BriefDayState }
  | { kind: 'sent'; day: string }
  | { kind: 'skipped'; day: string; reason: 'missed' | 'empty' }
  | { kind: 'failed'; day: string };

/** Builds and sends the brief for the day of `now`, outside the schedule; claims nothing. */
export async function sendDailyBriefNow(
  deps: Pick<DailyBriefSchedulerDeps, 'home' | 'channelsOf' | 'operatorUrl'>,
  config: DailyBriefConfig,
  now: number,
): Promise<{ day: string; empty: boolean }> {
  if (config.destination === null) throw new BriefDeliveryError('The daily brief is off: set a destination first.');
  const brief = await collectDailyBrief(deps.home, config, now, deps.operatorUrl?.());
  const rendered = renderDailyBrief(brief);
  await deliverDailyBrief(
    config.destination,
    { subject: rendered.subject, text: briefMessage(rendered) },
    deps.channelsOf,
  );
  return { day: brief.day, empty: isEmptyBrief(brief) };
}

/** One look at the clock: sends today's brief once it is due and not yet claimed, and any queued sends. */
export async function dailyBriefTick(deps: DailyBriefSchedulerDeps): Promise<TickResult> {
  const now = deps.now();
  const { config, queued } = await withBriefStore(deps.home, async (store) => ({
    config: await readBriefConfig(store),
    queued: await store.all<{ id: number }>('select id from daily_brief_requests order by id'),
  }));
  if (queued.length > 0) {
    // Sends asked for from the CLI: one send for all of them, never repeated.
    await withBriefStore(deps.home, (store) =>
      store.run(`delete from daily_brief_requests where id <= ?`, [queued.at(-1)?.id ?? 0]),
    );
    if (config.destination !== null)
      await sendDailyBriefNow(deps, config, now).catch((error: unknown) =>
        deps.warn?.({ error: error instanceof Error ? error.name : 'error' }, 'daily brief not sent'),
      );
  }
  if (config.destination === null) return { kind: 'off' };
  const day = localDay(now, config.zone);
  const due = wallInstant(day, config.time, config.zone);
  if (now < due) return { kind: 'not_due', day, dueAt: isoOf(due) };
  const stamp = isoOf(now);

  type Claim = { kind: 'claimed' } | { kind: 'done'; state: BriefDayState } | { kind: 'wait' } | { kind: 'missed' };
  const claim = await withBriefStore(deps.home, (store) =>
    store.transaction(async (tx): Promise<Claim> => {
      const row = await tx.get<BriefDayRow>('select * from daily_brief_days where day = ?', [day]);
      if (row === undefined) {
        if (config.missed === 'skip' && now - due > BRIEF_GRACE_MS) {
          await tx.run(
            `insert into daily_brief_days (day, state, reason, attempts, due_at, updated_at) values (?, 'skipped', 'missed', 0, ?, ?)`,
            [day, isoOf(due), stamp],
          );
          return { kind: 'missed' };
        }
        await tx.run(
          `insert into daily_brief_days (day, state, reason, attempts, due_at, updated_at) values (?, 'sending', null, 1, ?, ?)`,
          [day, isoOf(due), stamp],
        );
        return { kind: 'claimed' };
      }
      if (row.state !== 'failed' || row.attempts >= BRIEF_ATTEMPTS) return { kind: 'done', state: row.state };
      if (now - Date.parse(row.updated_at) < BRIEF_RETRY_MS) return { kind: 'wait' };
      const taken = await tx.run(
        `update daily_brief_days set state = 'sending', attempts = attempts + 1, updated_at = ?
           where day = ? and state = 'failed' and attempts < ?`,
        [stamp, day, BRIEF_ATTEMPTS],
      );
      return taken.changes === 1 ? { kind: 'claimed' } : { kind: 'done', state: row.state };
    }),
  );
  if (claim.kind === 'missed') return { kind: 'skipped', day, reason: 'missed' };
  if (claim.kind === 'done') return { kind: 'done', day, state: claim.state };
  if (claim.kind === 'wait') return { kind: 'done', day, state: 'failed' };

  const settle = (state: BriefDayState, reason: string | null) =>
    withBriefStore(deps.home, (store) =>
      store.run('update daily_brief_days set state = ?, reason = ?, updated_at = ? where day = ?', [
        state,
        reason,
        isoOf(deps.now()),
        day,
      ]),
    );
  try {
    const brief = await collectDailyBrief(deps.home, config, now, deps.operatorUrl?.());
    if (isEmptyBrief(brief) && config.empty === 'skip') {
      await settle('skipped', 'empty');
      return { kind: 'skipped', day, reason: 'empty' };
    }
    const rendered = renderDailyBrief(brief);
    await deliverDailyBrief(
      config.destination,
      { subject: rendered.subject, text: briefMessage(rendered) },
      deps.channelsOf,
    );
    await settle('sent', null);
    return { kind: 'sent', day };
  } catch (error) {
    // A fixed reason: an adapter's message may quote what it was given.
    await settle('failed', error instanceof BriefDeliveryError ? error.message : 'send_failed');
    deps.warn?.({ day, error: error instanceof Error ? error.name : 'error' }, 'daily brief not sent');
    return { kind: 'failed', day };
  }
}

/** The day's state as stored, for `brief.daily.show`. */
export async function briefDay(home: HomePath, day: string): Promise<BriefDayRow | undefined> {
  return withBriefStore(home, (store) => store.get<BriefDayRow>('select * from daily_brief_days where day = ?', [day]));
}

/** Queues a send for the running service (a CLI process holds no connections). */
export async function queueDailyBriefSend(home: HomePath, now: number): Promise<void> {
  await withBriefStore(home, (store) =>
    store.run('insert into daily_brief_requests (requested_at) values (?)', [isoOf(now)]),
  );
}

/** Starts the minute tick of the running service; one tick at a time. */
export function startDailyBrief(
  deps: DailyBriefSchedulerDeps,
  intervalMs = 60_000,
): { close(): void; tick(): Promise<TickResult | undefined> } {
  let running: Promise<TickResult | undefined> | undefined;
  const tick = () => {
    running ??= dailyBriefTick(deps)
      .catch((error: unknown) => {
        deps.warn?.({ error: error instanceof Error ? error.name : 'error' }, 'daily brief tick failed');
        return undefined;
      })
      .finally(() => {
        running = undefined;
      });
    return running;
  };
  const timer = setInterval(() => void tick(), intervalMs);
  timer.unref();
  return {
    close: () => clearInterval(timer),
    tick,
  };
}
