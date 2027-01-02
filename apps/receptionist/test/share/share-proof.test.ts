// S23.46 to S23.49 (s23-proof, PANT-3501): the scripted walk of docs/plan.md sections 1 and 4.4 of
// cardea-s23-improve-for-others on a test home seeded with private data in every place an install keeps it. A person
// switches improve for others on; share.prepare runs the real candidates, restatement and private index with a fake
// judge whose drafts hold each planted case, and code refuses every one; a split line is refused across lessons; one
// clean share is approved after reading its exact bytes and exported as a file and a prefilled issue link that hold
// nothing seeded. Every name, number and line is invented; email addresses are built at run time so this file passes
// the repository scan. No network: fetch throws and is never called.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openBookingStore } from '../../src/booking/store.js';
import { createCallRecordsAccess, recordCall } from '../../src/calls/sqlite-store.js';
import { libraryRoot } from '../../src/character/library.js';
import { withReceptionistFile } from '../../src/core/meetings-access.js';
import { improveStore } from '../../src/settings/improve-store.js';
import { HELD_CALLS_MIN } from '../../src/share/candidates.js';
import { buildInstallIndex } from '../../src/share/install-index.js';
import { parseLessonFileText } from '../../src/share/lesson.js';
import { checkShareFile, checkShareLesson, type Refusal } from '../../src/share/lesson-check.js';
import { prepareLessons } from '../../src/share/prepare.js';
import type { RestateAnswer, RestateRequest, RestateResult, Restater } from '../../src/share/restate.js';
import { loadScanRules } from '../../src/share/rule-table.js';
import { shareHash } from '../../src/share/store.js';
import type { HomePath, Slug } from '../../src/store/slug.js';
import type { Store } from '../../src/store/sqlite.js';
import { callWithMessage, facts, message } from '../calls-store/fixtures.js';
import { STYLE_NOTE } from './fixtures.js';
import { personAtTerminal, shareHome } from './share-support.js';

const STUDIO = 'studio' as Slug;
const REPO = 'example-org/lessons';
const NOW = '2026-12-01T10:00:00.000Z';
const email = (local: string, domain: string) => [local, domain].join('@');
const later = (i: number) => new Date(Date.now() + 60_000 * (i + 1)).toISOString();

// What the home keeps: each value is planted below and compared with the exported file directly.
const SEEDED = {
  brand: 'Quillfeather Roofing',
  blurb: 'Roof repairs in Thornbury',
  operator: 'Marisol Okonkwo',
  offers: 'Free gutter checks for Brackenridge members',
  neverSay: 'the Ostrander settlement',
  forward: '+17205550134',
  callers: [
    {
      name: 'Tobiah Fenwright',
      number: '+17205550177',
      email: email('tobiah', 'fenwrightmail.test'),
      lines: [
        'My basement floods every spring since the new drain went in.',
        // Ordinary words only: a lesson may hold part of it, never a run of 4 of its words.
        'It comes back up through the drain each time.',
      ],
    },
    {
      name: 'Zoë Lindqvist',
      number: '+17205550188',
      email: email('zlq', 'lindqvistpost.test'),
      lines: ['The chimney flashing came loose in the wind last night.'],
    },
  ],
  faqTitle: 'Parking at Wexmoor yard',
  faqBody: 'Vans park behind the depot gate after six.',
  memory: 'Prefers the Larkspur entrance on visits',
  meeting: 'Kickoff with Draycott Holdings',
  booking: 'Survey at Hollowmere farm',
  character: 'Pemberly',
} as const;

// The receptionist's own style notes: the loop kept them, so they are candidates (and private text themselves).
const NOTES = [
  'Slow down a little near the end.',
  'Use plain words.',
  'Pause after the greeting.',
  'Smile in the voice.',
  'Repeat the time once.',
  'Thank them at the end.',
  'Keep the pace even.',
  'Spell nothing out.',
];

/** Each planted case of section 4.4: a draft the fake judge gives, and the refusal code must give for it. */
const PLANTED: { what: string; text: string; rule: Refusal['rule'] }[] = [
  { what: 'the operator name', text: 'Ask whether okonkwo is free first.', rule: 'word' },
  { what: 'the company', text: 'Say quillfeather before anything else.', rule: 'word' },
  { what: 'the blurb', text: 'Mention thornbury when asked where.', rule: 'word' },
  { what: 'a contact name', text: 'Thank fenwright for waiting.', rule: 'word' },
  { what: 'a contact number, spelled out', text: 'Read back zero one seven seven slowly.', rule: 'number' },
  { what: 'a contact email', text: 'Greet tobiah warmly.', rule: 'word' },
  { what: 'the other contact name', text: 'Write lindqvist on the note.', rule: 'word' },
  { what: 'the other contact number, spelled out', text: 'Read back zero one eight eight slowly.', rule: 'number' },
  { what: 'the other contact email', text: 'Write lindqvistpost on the note.', rule: 'word' },
  { what: 'a meeting title', text: 'Confirm the draycott kickoff time.', rule: 'word' },
  { what: 'a booking', text: 'Confirm the hollowmere survey time.', rule: 'word' },
  { what: 'a memory entry', text: 'Point callers to the larkspur door.', rule: 'word' },
  { what: 'a knowledge entry', text: 'Say wexmoor parking is free.', rule: 'word' },
  { what: 'a knowledge body run', text: 'Say vans park behind the depot.', rule: 'run' },
  { what: 'a never-say phrase', text: 'Never bring up ostrander.', rule: 'word' },
  { what: 'the forward number, spaced', text: 'Offer 0 1 3 4 for urgent calls.', rule: 'number' },
  { what: 'persona text', text: 'Offer brackenridge members a check.', rule: 'word' },
  { what: 'a character file', text: 'Sign off as pemberly.', rule: 'word' },
  {
    what: 'a transcript, a run of 4 words in changed case',
    text: 'Ask if MY BASEMENT FLOODS EVERY time it rains.',
    rule: 'run',
  },
  { what: 'the other transcript', text: 'Ask whether the flashing came loose in storms.', rule: 'run' },
  { what: 'a name inside a brace', text: 'Greet {Fenwright} by name.', rule: 'word' },
  { what: 'a host with a space before the dot', text: 'Point them to fenwrightmail .test today.', rule: 'word' },
  { what: 'a contact name with its accent dropped', text: 'Thank zoe for waiting.', rule: 'word' },
];

// The clean drafts of the last run: three style notes and a question pattern; the scoring correction needs no model.
const CLEAN_NOTES = [
  'Say the next step in one sentence, then stop and let the caller answer.',
  'Ask one question at a time and wait for the answer.',
  'Keep each reply short so the caller can speak.',
];
const CLEAN_QUESTION: RestateAnswer = {
  question: 'purpose',
  text: 'What can {company} help you with today, {caller}?',
};

/** Inserts one row into a real table, filling required columns the test does not care about. */
async function insertRow(store: Store, table: string, values: Record<string, unknown>): Promise<void> {
  const columns = await store.all<{ name: string; type: string; notnull: number; dflt_value: unknown }>(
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

/** A judge scorecard for a call, every area at `score` unless given. */
async function score(store: Store, callId: string, at: string, areas: Record<string, number>) {
  const result = {
    score: 70,
    areas: Object.entries(areas).map(([area, s]) => ({ area, weight: 10, score: s, measured: s, marks: [] })),
  };
  await store.run(
    "insert into call_scores (call_id, score, judge_model, judged_at, result) values (?, 70, 'llm.fake', ?, ?)",
    [callId, at, JSON.stringify(result)],
  );
}

const HELD = { moving_on: 70, answering: 70, ending: 40 };

/** Plants every kind of private data an install keeps in the receptionist `studio` and the library. */
async function seedHome(h: Awaited<ReturnType<typeof shareHome>>['h']) {
  const home = h.home;
  await h.storeBlock('studio', 'meetings', { cover: { operator_names: [SEEDED.operator] } });
  await h.storeRuleBlock('studio', 'never_say', { version: 1, phrases: [SEEDED.neverSay] });
  await h.storeRuleBlock('studio', 'screening', {
    version: 1,
    forward_targets: [{ id: 'site-office', label: 'Site office', e164: SEEDED.forward }],
  });
  await withReceptionistFile(home, STUDIO, async (store) => {
    await store.run('update profile set brand = ?, blurb = ?', [SEEDED.brand, SEEDED.blurb]);
    // The call the loop learned from, then its kept changes: style notes, a question order, and an offer (never a
    // candidate: persona keys stay the operator's own).
    await recordCall(store, callWithMessage(9, { callId: 'call-0', facts: facts({ startedAt: NOW }) }));
    await score(store, 'call-0', NOW, { moving_on: 52, answering: 40, ending: 40 });
    const loop = improveStore(store, { actor: 'system', via: 'cli' }, 'call-0');
    await loop.apply({ 'improve.style_notes': NOTES }, { area: 'moving_on', from: 52, to: 66 });
    await loop.apply({ 'improve.question_order': ['reason', 'name'] }, { area: 'answering', from: 40, to: 60 });
    await loop.apply(
      { 'persona.offers': [{ kind: 'knowledge', text: SEEDED.offers }] },
      { area: 'showing', from: 30, to: 60 },
    );
    // Two contacts with names, numbers and transcripts, then more scored calls: every change held.
    for (const [i, caller] of SEEDED.callers.entries()) {
      const at = later(i);
      await recordCall(
        store,
        callWithMessage(i + 1, {
          endedAt: at,
          message: message(i + 1, { callerName: caller.name, callbackNumber: caller.number, createdAt: at }),
          facts: facts({
            startedAt: at,
            turns: [
              { idx: 0, role: 'assistant', text: 'Hello, how can I help?' },
              ...caller.lines.map((text, j) => ({ idx: j + 1, role: 'party' as const, text })),
            ],
          }),
        }),
      );
      await score(store, `call-000${i + 1}`, at, HELD);
    }
    for (let i = 2; i < HELD_CALLS_MIN; i += 1) {
      const at = later(i);
      await recordCall(store, callWithMessage(i + 1, { endedAt: at, facts: facts({ startedAt: at }) }));
      await score(store, `call-000${i + 1}`, at, HELD);
    }
    await insertRow(store, 'kg_nodes', { id: 'p-1', kind: 'person', title: SEEDED.callers[0].name });
    for (const [i, caller] of SEEDED.callers.entries())
      await insertRow(store, 'kg_node_keys', {
        kind: 'email',
        normalised: caller.email,
        node_id: `p-${i + 1}`,
        value: caller.email,
      });
    await insertRow(store, 'kg_nodes', { id: 'kn-1', kind: 'faq', title: SEEDED.faqTitle, body: SEEDED.faqBody });
    await insertRow(store, 'adapter_kv', {
      key: 'memory.builtin/contact-1/note',
      value: JSON.stringify({ v: 1, value: SEEDED.memory, visibility: 'private' }),
    });
    await insertRow(store, 'meetings', {
      id: 'm-1',
      origin: 'invitation',
      state: 'scheduled',
      platform: 'zoom',
      way_in: 'link',
      title: SEEDED.meeting,
    });
    const bookings = await openBookingStore(store);
    await bookings.create({
      eventTypeId: 'survey',
      slotStart: NOW,
      state: 'booked',
      attendeeName: SEEDED.callers[0].name,
      attendeeTimeZone: 'Europe/London',
      title: SEEDED.booking,
    });
  });
  const character = join(libraryRoot(home), 'c-1');
  mkdirSync(character, { recursive: true });
  writeFileSync(join(character, 'character.yaml'), `name: ${SEEDED.character}\npersonality: calm and dry\n`);
}

/** A person's own review of a held call: the judge's ending score 40 is too harsh for them (a scoring correction). */
async function review(home: HomePath) {
  await withReceptionistFile(home, STUDIO, (store) =>
    createCallRecordsAccess(store).reviewCall('call-0003', {
      rating: 'good',
      note: '',
      tags: [],
      areas: { ending: 90 },
      at: later(20),
    }),
  );
}

/** The fake judge: answers from the drafts it was given, in order, and keeps every request it was told. */
function fakeJudge() {
  const told: RestateRequest[] = [];
  const drafts: RestateAnswer[] = [];
  const restater: Restater = {
    async restate(request) {
      told.push(request);
      const answer = drafts.shift();
      if (answer === undefined) throw new Error('the walk gave the fake judge too few drafts');
      return { answer, costCents: 1 };
    },
  };
  return { told, drafts, restater };
}

const fold = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const wordsOf = (text: string) => fold(text).match(/[a-z]+/g) ?? [];
const seededTexts = (): string[] => [
  SEEDED.brand,
  SEEDED.blurb,
  SEEDED.operator,
  SEEDED.offers,
  SEEDED.neverSay,
  SEEDED.faqTitle,
  SEEDED.faqBody,
  SEEDED.memory,
  SEEDED.meeting,
  SEEDED.booking,
  SEEDED.character,
  ...NOTES,
  ...SEEDED.callers.flatMap((c) => [c.name, c.email, ...c.lines]),
];
// The invented words of the seed; the ordinary words (the, at, in) are not private.
const SEEDED_WORDS = [
  'quillfeather',
  'thornbury',
  'marisol',
  'okonkwo',
  'brackenridge',
  'ostrander',
  'tobiah',
  'fenwright',
  'fenwrightmail',
  'zoe',
  'lindqvist',
  'zlq',
  'lindqvistpost',
  'wexmoor',
  'larkspur',
  'draycott',
  'hollowmere',
  'pemberly',
];

const lessonCheck = fileURLToPath(new URL('../../../../scripts/lesson-check.mjs', import.meta.url));

describe('S23.46 to S23.49 the walk on a seeded test home', () => {
  const fetchSpy = vi.fn(async () => {
    throw new Error('Cardea makes no network call to share');
  });
  beforeEach(() => {
    vi.stubGlobal('fetch', fetchSpy);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('refuses every planted case, refuses a split line, and exports one clean share that holds nothing seeded', async () => {
    const judge = fakeJudge();
    const results: RestateResult[] = [];
    // The real path of share.prepare: the receptionist's candidates, the install's index and the checker; only the
    // judge model is a fake.
    const s = await shareHome({
      shareLessons: async (home, slug, skip) => {
        const result = await withReceptionistFile(home as HomePath, slug as Slug, (store) =>
          prepareLessons(home as HomePath, store, judge.restater, skip),
        );
        results.push(result);
        return result;
      },
    });
    await seedHome(s.h);

    // S23.46: a person switches it on at the terminal.
    await s.switchOn();
    expect((await s.list()).on).toBe(true);

    // Each run restates all 8 notes and the question order. The first two runs draft only planted cases; the last
    // drafts the clean lessons and the rest of the planted cases, after a person's review gives a scoring correction.
    const runs: { drafts: RestateAnswer[]; planted: (typeof PLANTED)[number][] }[] = [];
    const queue = [...PLANTED];
    const take = (n: number) => queue.splice(0, n);
    for (let run = 0; run < 2; run += 1) {
      const notes = take(NOTES.length);
      const [question] = take(1);
      if (question === undefined) throw new Error('too few planted cases');
      runs.push({
        drafts: [...notes.map((p) => ({ text: p.text })), { question: 'purpose', text: question.text }],
        planted: [...notes, question],
      });
    }
    const rest = take(NOTES.length - CLEAN_NOTES.length);
    expect(queue).toEqual([]);
    runs.push({
      drafts: [...CLEAN_NOTES.map((text) => ({ text })), ...rest.map((p) => ({ text: p.text })), CLEAN_QUESTION],
      planted: rest,
    });

    const outputs: { prepared: { id: string; hash: string }[]; refused: number }[] = [];
    for (const [i, run] of runs.entries()) {
      if (i === runs.length - 1) await review(s.h.home);
      judge.drafts.push(...run.drafts);
      const res = await s.cli(['share', 'prepare', 'studio']);
      expect(res.err, `run ${i}`).toBe('');
      outputs.push(res.json);
      const result = results[i] as RestateResult;
      // Refusals come in the order the drafts were asked for; each names its layer, field and rule only.
      expect(result.refused.map((r) => r.kind)).toEqual(
        run.planted.map((_, j) => (i < 2 && j === run.planted.length - 1 ? 'question_pattern' : 'style_note')),
      );
      for (const [j, planted] of run.planted.entries()) {
        expect(result.refused[j]?.refused, planted.what).toContainEqual({
          layer: 'private',
          field: 'text',
          rule: planted.rule,
        });
      }
      expect(res.json.refused, `run ${i}`).toBe(run.planted.length);
      expect(judge.drafts, `run ${i}`).toEqual([]);
    }
    // Every planted case was drafted once and refused by code.
    expect(results.reduce((n, r) => n + r.refused.length, 0)).toBe(PLANTED.length);
    // The kept offer change was never a candidate, so the judge was never told it.
    expect(JSON.stringify(judge.told)).not.toMatch(/brackenridge|gutter/i);
    expect(judge.told.filter((r) => r.kind === 'style_note').map((r) => (r as { note: string }).note)).toEqual(
      [0, 1, 2].flatMap(() => NOTES),
    );

    // S23.48: exactly one share, from the clean drafts.
    expect(outputs.slice(0, 2).map((o) => o.prepared)).toEqual([[], []]);
    expect(outputs[2]?.prepared).toHaveLength(1);
    const { id, hash } = outputs[2]?.prepared[0] ?? { id: '', hash: '' };
    const listed = await s.list();
    expect(listed.shares).toHaveLength(1);
    const share = listed.shares[0] as { id: string; state: string; hash: string; file: string; kinds: string[] };
    expect(share).toMatchObject({ id, state: 'waiting', hash });
    expect(shareHash(share.file)).toBe(hash);
    const parsed = parseLessonFileText(share.file);
    if (!parsed.ok) throw new Error('the share is not a lesson file');
    expect(parsed.file.lessons.map((l) => l.kind)).toEqual([
      'style_note',
      'style_note',
      'style_note',
      'question_pattern',
      'scoring_correction',
    ]);
    expect(parsed.file.lessons.slice(0, 3).map((l) => (l as { text: string }).text)).toEqual(CLEAN_NOTES);
    expect(parsed.file.lessons[3]).toMatchObject(CLEAN_QUESTION);
    expect(parsed.file.lessons[4]).toMatchObject({ area: 'ending', measure: 'GOODBYE', direction: 'too_harsh' });

    // S23.47: a transcript line split over two lessons is refused across lessons, and the share does not change.
    const first = await s.cli([
      'share',
      'edit',
      id,
      '--lesson',
      '1',
      '--text',
      'Ask the caller once more if it comes back',
    ]);
    expect(first.err).toBe('');
    const split = await s.cli([
      'share',
      'edit',
      id,
      '--lesson',
      '2',
      '--text',
      'Up through the end, keep the same step.',
    ]);
    expect(split.code).not.toBe(0);
    expect(split.err).toContain('run_across');
    expect(split.err).not.toMatch(/comes back|up through/i);
    expect((await s.list()).shares[0]?.file).toBe(first.json.file);
    // Put back as the judge drafted it: the same bytes, so the same hash the person will read.
    const back = await s.cli(['share', 'edit', id, '--lesson', '1', '--text', CLEAN_NOTES[0] as string]);
    expect(back.err).toBe('');
    expect(back.json.hash).toBe(hash);

    // S23.47: the record check refuses a style note on a persona key, whatever its words.
    const index = await buildInstallIndex(s.h.home);
    const context = { scanRules: loadScanRules(), privateIndex: index };
    const persona = checkShareLesson({ ...STYLE_NOTE, key: 'persona.offers' }, context);
    expect(persona.ok).toBe(false);
    if (!persona.ok) expect(persona.refused.map((r) => r.layer)).toContain('record');

    // S23.48: the person approves at the terminal after reading the whole file and the line of section 4.2.
    const person = personAtTerminal();
    const approved = await s.h.run(['share', 'approve', id, '--hash', hash], person.opts);
    expect(approved.err).toBe('');
    const seen = person.seen.join('\n');
    expect(seen).toContain('This text will be public on GitHub under your own account.');
    expect(seen).toContain(share.file.trim());
    expect(seen).toContain(`hash ${hash}`);
    expect((await s.list()).shares[0]?.state).toBe('approved');

    // The repository address is protected too; then the export: the approved bytes and a link that decodes to them.
    expect((await s.h.run(['share', 'repository', REPO], personAtTerminal().opts)).err).toBe('');
    const exported = await s.cli(['share', 'export', id]);
    expect(exported.err).toBe('');
    expect(exported.json).toMatchObject({ id, hash });
    const file = readFileSync(exported.json.path, 'utf8');
    expect(file).toBe(share.file);
    expect(shareHash(file)).toBe(hash);
    expect(exported.json.links).toHaveLength(1);
    const link = new URL(exported.json.links[0]);
    expect(`${link.origin}${link.pathname}`).toBe(`https://github.com/${REPO}/issues/new`);
    expect(link.searchParams.get('lesson')).toBe(file);

    // S23.49: the file holds no seeded word, no run of 4 seeded words and no 4 digits of a seeded number, folded for
    // case and accents, compared with the seeded values themselves.
    const fileWords = wordsOf(file);
    for (const word of SEEDED_WORDS) expect(fileWords, word).not.toContain(word);
    const fileRuns = new Set(fileWords.map((_, i) => fileWords.slice(i, i + 4).join(' ')));
    for (const text of seededTexts()) {
      const words = wordsOf(text);
      for (let i = 0; i + 4 <= words.length; i += 1) {
        const run = words.slice(i, i + 4).join(' ');
        expect(fileRuns.has(run), run).toBe(false);
      }
    }
    // All but the share's own id: 16 random hex characters, which hold any given 4 digits now and then.
    const shareId = parsed.file.share_id;
    expect(shareId).toMatch(/^[0-9a-f]{16}$/);
    expect(file.split(shareId)).toHaveLength(2);
    const fileDigits = file.replace(shareId, ' ').replace(/\D/g, ' ');
    for (const number of [SEEDED.forward, ...SEEDED.callers.map((c) => c.number)]) {
      const digits = number.replace(/\D/g, '');
      for (let i = 0; i + 4 <= digits.length; i += 1) expect(fileDigits).not.toContain(digits.slice(i, i + 4));
    }
    // It passes the share check against a fresh index, and the repository's own check.
    expect(
      checkShareFile(parsed.file, { scanRules: loadScanRules(), privateIndex: await buildInstallIndex(s.h.home) }).ok,
    ).toBe(true);
    const checked = spawnSync(
      process.execPath,
      ['--import', import.meta.resolve('tsx'), lessonCheck, exported.json.path],
      {
        encoding: 'utf8',
        env: { ...process.env, CARDEA_LESSON_CHECKER: 'src' },
      },
    );
    expect(checked.stderr).toBe('');
    expect(checked.status, checked.stdout).toBe(0);

    // S23.47: no planted text in what share.prepare answered, the shares, their audit or the install's audit.
    const shares = await s.registry<Record<string, unknown>>('select * from shares');
    const audit = await s.registry<Record<string, unknown>>('select * from share_audit');
    const systemAudit = await s.registry<Record<string, unknown>>('select * from system_audit');
    const kept = fold(JSON.stringify({ outputs, shares, audit, systemAudit }));
    for (const word of SEEDED_WORDS) expect(kept, word).not.toMatch(new RegExp(`\\b${word}\\b`));
    for (const planted of PLANTED) expect(kept).not.toContain(fold(planted.text));
    expect(audit.every((row) => Object.keys(row).every((k) => !/text|body|file/.test(k)))).toBe(true);

    // Cardea sent nothing.
    expect(fetchSpy).not.toHaveBeenCalled();
    await s.close();
  });
});
