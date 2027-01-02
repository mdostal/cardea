// The install's private index (s23-private-index, S23.13 and S23.14): a test home seeded with invented private data in
// every place an install keeps it, and the planted lessons of docs/plan.md section 4.4, each refused by code. Every
// name, number and line is invented; email addresses are built at run time so this file passes the repository scan.
import { mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { openBookingStore } from '../../src/booking/store.js';
import { libraryRoot } from '../../src/character/library.js';
import { buildInstallIndex } from '../../src/share/install-index.js';
import { LESSON_FORMAT, lessonFileText } from '../../src/share/lesson.js';
import { checkShareFile, checkShareLesson, type Refusal } from '../../src/share/lesson-check.js';
import type { PrivateIndexResult } from '../../src/share/private-index.js';
import { loadScanRules } from '../../src/share/rule-table.js';
import { addShare, withShareStore } from '../../src/share/store.js';
import type { HomePath, Slug } from '../../src/store/slug.js';
import type { Store } from '../../src/store/sqlite.js';
import { callWithMessage, type Fixture, facts, homeWith, message, seed } from '../calls-store/fixtures.js';
import { makeHome, receptionistDbPath } from '../store/fixtures.js';
import { QUESTION_PATTERN, RULE_WORDING, STYLE_NOTE } from './fixtures.js';

const scanRules = loadScanRules();
const NOW = '2026-12-01T10:00:00.000Z';
const email = (local: string, domain: string) => [local, domain].join('@');

/** Inserts one row into a real table, filling required columns the test does not care about. */
async function insertRow(store: Store, table: string, values: Record<string, unknown>): Promise<void> {
  const columns = await store.all<{ name: string; type: string; notnull: number; dflt_value: unknown; pk: number }>(
    `pragma table_info(${table})`,
  );
  const row: Record<string, unknown> = {};
  for (const c of columns) {
    if (c.name in values) row[c.name] = values[c.name];
    else if (c.notnull === 1 && c.dflt_value === null) row[c.name] = /INT|REAL/i.test(c.type) ? 0 : NOW;
  }
  const names = Object.keys(row);
  await store.run(
    `insert into ${table} (${names.join(', ')}) values (${names.map(() => '?').join(', ')})`,
    Object.values(row),
  );
}

async function seedHome(): Promise<Fixture> {
  const f = await homeWith(['front-desk']);
  const store = await f.stores.get(f.slugs['front-desk'] as Slug);
  await store.run('update profile set brand = ?, blurb = ?', ['Quillfeather Roofing', 'Roof repairs in Thornbury']);
  const document = {
    meetings: { cover: { operator_names: ['Marisol Okonkwo'] } },
    persona: { offers: [{ kind: 'service', text: 'Free gutter checks for Brackenridge members' }] },
    response_rules: {
      never_say: ['the Ostrander settlement'],
      screening: { forward_targets: [{ label: 'Site office', e164: '+17205550134' }] },
    },
  };
  await store.run(
    'insert into settings (singleton, document, updated_at) values (1, ?, ?) ' +
      'on conflict (singleton) do update set document = excluded.document',
    [JSON.stringify(document), NOW],
  );
  // Two contacts with names, numbers and emails, each with a transcript.
  await seed(f, 'front-desk', [
    callWithMessage(1, {
      message: message(1, { callerName: 'Tobiah Fenwright', callbackNumber: '+17205550177' }),
      facts: facts({
        turns: [
          { idx: 0, role: 'assistant', text: 'Hello, how can I help?' },
          { idx: 1, role: 'party', text: 'My basement floods every spring since the new drain went in.' },
        ],
      }),
    }),
    callWithMessage(2, {
      message: message(2, { callerName: 'Zoë Lindqvist', callbackNumber: '+17205550188' }),
      facts: facts({
        turns: [
          { idx: 0, role: 'assistant', text: 'Hello, how can I help?' },
          { idx: 1, role: 'party', text: 'The chimney flashing came loose in the wind last night.' },
        ],
      }),
    }),
  ]);
  await insertRow(store, 'kg_nodes', { id: 'p-1', kind: 'person', title: 'Tobiah Fenwright' });
  await insertRow(store, 'kg_node_keys', {
    kind: 'email',
    normalised: email('tobiah', 'fenwrightmail.test'),
    node_id: 'p-1',
    value: email('tobiah', 'fenwrightmail.test'),
  });
  await insertRow(store, 'kg_node_keys', {
    kind: 'email',
    normalised: email('zlq', 'lindqvistpost.test'),
    node_id: 'p-2',
    value: email('zlq', 'lindqvistpost.test'),
  });
  // A knowledge entry, a memory entry, a meeting titled with a client name and a booking.
  await insertRow(store, 'kg_nodes', {
    id: 'kn-1',
    kind: 'faq',
    title: 'Parking at Wexmoor yard',
    body: 'Vans park behind the depot gate after six.',
  });
  await insertRow(store, 'adapter_kv', {
    key: 'memory.builtin/contact-1/note',
    value: JSON.stringify({ v: 1, value: 'Prefers the Larkspur entrance on visits', visibility: 'private' }),
  });
  await insertRow(store, 'meetings', {
    id: 'm-1',
    origin: 'invitation',
    state: 'scheduled',
    platform: 'zoom',
    way_in: 'link',
    title: 'Kickoff with Draycott Holdings',
  });
  const bookings = await openBookingStore(store);
  await bookings.create({
    eventTypeId: 'survey',
    slotStart: NOW,
    state: 'booked',
    attendeeName: 'Tobiah Fenwright',
    attendeeTimeZone: 'Europe/London',
    title: 'Survey at Hollowmere farm',
  });
  // A character file in the library.
  const character = join(libraryRoot(f.home), 'c-1');
  mkdirSync(character, { recursive: true });
  writeFileSync(join(character, 'character.yaml'), 'name: Pemberly\npersonality: calm and dry\n');
  return f;
}

/** Every file in the home with its size, except SQLite's own journal files. */
function filesOf(home: HomePath): Map<string, number> {
  const out = new Map<string, number>();
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (!/-(?:wal|shm|journal)$/.test(entry.name)) out.set(path, statSync(path).size);
    }
  };
  walk(home);
  return out;
}

describe('a seeded home (S23.13)', () => {
  let f: Fixture;
  let index: PrivateIndexResult;
  beforeEach(async () => {
    f = await seedHome();
    index = await buildInstallIndex(f.home);
  });

  const refused = (lesson: unknown): Refusal[] => {
    const result = checkShareLesson(lesson, { scanRules, privateIndex: index });
    return result.ok ? [] : result.refused;
  };
  const privateRules = (text: string) =>
    refused({ ...STYLE_NOTE, text })
      .filter((r) => r.layer === 'private')
      .map((r) => r.rule);

  it('builds the index', () => {
    expect(index.ok).toBe(true);
  });

  const planted: [string, string, string][] = [
    ['the operator name', 'Ask whether okonkwo is free first.', 'word'],
    ['the company', 'Say quillfeather before anything else.', 'word'],
    ['the blurb', 'Mention thornbury when asked where.', 'word'],
    ['a contact name', 'Thank fenwright for waiting.', 'word'],
    ['a contact name with its accent dropped', 'Thank zoe for waiting.', 'word'],
    ['an email local part', 'Greet tobiah warmly.', 'word'],
    ['an email domain label', 'Write lindqvistpost on the note.', 'word'],
    ['a contact number, spelled out', 'Read back zero one seven seven slowly.', 'number'],
    ['the forward number, spaced', 'Offer 0 1 3 4 for urgent calls.', 'number'],
    ['a meeting title', 'Confirm the draycott kickoff time.', 'word'],
    ['a booking title', 'Confirm the hollowmere survey time.', 'word'],
    ['a memory entry', 'Point callers to the larkspur door.', 'word'],
    ['a knowledge entry', 'Say wexmoor parking is free.', 'word'],
    ['a knowledge body run', 'Say vans park behind the depot.', 'run'],
    ['a never-say phrase', 'Never bring up ostrander.', 'word'],
    ['persona text', 'Offer brackenridge members a check.', 'word'],
    ['a character file', 'Sign off as pemberly.', 'word'],
    ['a transcript run with changed case', 'Ask if MY BASEMENT FLOODS EVERY time it rains.', 'run'],
    ['the second transcript', 'Ask whether the flashing came loose in storms.', 'run'],
    ['a name inside a brace', 'Greet {Fenwright} by name.', 'word'],
    ['a host with a space before the dot', 'Point them to fenwrightmail .test today.', 'word'],
  ];

  for (const [what, text, rule] of planted) {
    it(`refuses ${what}, with the reason and no text`, () => {
      expect(privateRules(text)).toContain(rule);
      const whole = JSON.stringify(checkShareLesson({ ...STYLE_NOTE, text }, { scanRules, privateIndex: index }));
      for (const word of text.toLowerCase().match(/[a-z]{5,}/g) ?? []) {
        if (!['refused', 'private', 'layer', 'field', 'number'].includes(word)) expect(whole).not.toContain(word);
      }
    });
  }

  it('refuses a transcript line split over two lessons', () => {
    const file = {
      format: LESSON_FORMAT,
      share_id: '0123456789abcdef',
      lessons: [
        { ...STYLE_NOTE, text: 'Stay calm if they say the chimney' },
        { ...RULE_WORDING, text: 'Flashing came first is a timing cue.' },
      ],
    };
    const result = checkShareFile(file, { scanRules, privateIndex: index });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.refused).toContainEqual({ layer: 'private', field: 'lessons', rule: 'run_across' });
  });

  it('refuses a lesson whose kind says style_note but carries a setting key', () => {
    const result = checkShareLesson(
      { ...STYLE_NOTE, key: 'persona.offers', text: 'Keep offers short.' },
      { scanRules, privateIndex: index },
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.refused.map((r) => r.layer)).toContain('record');
  });

  it('passes a general lesson', () => {
    expect(refused(STYLE_NOTE)).toEqual([]);
    expect(refused({ ...QUESTION_PATTERN, text: 'What is the call about, {caller}?' })).toEqual([]);
  });
});

describe('stored shares (S23.35)', () => {
  const OWN = { ...STYLE_NOTE, text: 'Let a short word of thanks close each call before you hang up.' };

  async function withStoredShare() {
    const f = await homeWith(['front-desk']);
    const id = '0123456789abcdef';
    await withShareStore(f.home, (store) =>
      addShare(
        store,
        {
          id,
          receptionist: 'front-desk',
          body: lessonFileText({ format: LESSON_FORMAT, share_id: id, lessons: [OWN] }),
          kinds: ['style_note'],
          sources: ['v1'],
        },
        { at: 1, via: 'cli' },
      ),
    );
    return f;
  }

  it("leaves the share tables out, so a share's own text does not refuse it when checked again", async () => {
    const f = await withStoredShare();
    const index = await buildInstallIndex(f.home);
    expect(index.ok).toBe(true);
    expect(checkShareLesson(OWN, { scanRules, privateIndex: index }).ok).toBe(true);
    const file = { format: LESSON_FORMAT, share_id: '0123456789abcdef', lessons: [OWN] };
    expect(checkShareFile(file, { scanRules, privateIndex: index }).ok).toBe(true);
  });

  it('still indexes every other table: the same words kept anywhere else refuse it', async () => {
    const f = await withStoredShare();
    const store = await f.stores.get(f.slugs['front-desk'] as Slug);
    await insertRow(store, 'kg_nodes', { id: 'n-1', kind: 'note', title: OWN.text });
    const index = await buildInstallIndex(f.home);
    const result = checkShareLesson(OWN, { scanRules, privateIndex: index });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.refused).toContainEqual({ layer: 'private', field: 'text', rule: 'run' });
  });
});

describe('fail-closed and read-only (S23.14)', () => {
  it('gives no index for a home without a registry, without throwing', async () => {
    expect(await buildInstallIndex(makeHome())).toEqual({ ok: false, reason: 'no_registry' });
  });

  it('gives no index when a registered receptionist file is missing', async () => {
    const f = await homeWith(['front-desk']);
    await f.stores.closeAll();
    await f.registry.close();
    rmSync(receptionistDbPath(f.home, 'front-desk'));
    expect((await buildInstallIndex(f.home)).ok).toBe(false);
  });

  it('gives no index when a receptionist file is broken', async () => {
    const f = await homeWith(['front-desk']);
    await f.stores.closeAll();
    await f.registry.close();
    const path = receptionistDbPath(f.home, 'front-desk');
    for (const suffix of ['-wal', '-shm']) rmSync(`${path}${suffix}`, { force: true });
    writeFileSync(path, 'not a database');
    expect((await buildInstallIndex(f.home)).ok).toBe(false);
  });

  it('builds from everything else when no transcript was kept', async () => {
    const f = await homeWith(['front-desk']);
    const store = await f.stores.get(f.slugs['front-desk'] as Slug);
    await store.run('update profile set brand = ?', ['Quillfeather Roofing']);
    const index = await buildInstallIndex(f.home);
    expect(index.ok).toBe(true);
    const result = checkShareLesson(
      { ...STYLE_NOTE, text: 'Say quillfeather first.' },
      { scanRules, privateIndex: index },
    );
    expect(result.ok).toBe(false);
  });

  it('writes nothing into the home', async () => {
    const f = await seedHome();
    await f.stores.closeAll();
    const before = filesOf(f.home);
    expect((await buildInstallIndex(f.home)).ok).toBe(true);
    expect(filesOf(f.home)).toEqual(before);
  });
});
