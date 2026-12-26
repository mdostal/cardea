// PANT-3532: what the Customize page stands on: the starter personas, the speech providers read from the adapters,
// an assistant tried before it is saved, and turns by the week.
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ADAPTERS } from '../../src/adapters/index.js';
import { pickAssistant, pickByWeek, type RolePairing, weekNumber } from '../../src/assistants/model.js';
import { ownStarterDir, readStarters } from '../../src/assistants/starters.js';
import { readAssistants } from '../../src/assistants/store.js';
import { browserRefusal } from '../../src/control/ui/browser-operations.js';
import { settingsHome } from '../settings/helpers.js';
import { signInBrowser } from '../support/browser-session.js';
import { SLUG } from '../support/fake-providers.js';
import { type LivePhone, livePhone } from '../support/live-phone.js';

let phone: LivePhone | undefined;
afterEach(async () => {
  await phone?.close();
  phone = undefined;
});

const OWN = `format_version: 1
title: Night shift
name: Wren
suits: Hotels after midnight
tone: Low and unhurried.
bio: Assumes the caller is tired and keeps it short.
line: Good evening. The desk is quiet, so take your time.
voice_words: [soft]
`;

describe('starter personas', () => {
  it('ships the ten of the ticket, each with a name, a manner, a line and what it suits', async () => {
    const h = await settingsHome();
    const { starters, skipped } = readStarters(h.home);
    expect(skipped).toEqual([]);
    expect(starters.map((one) => one.title)).toEqual([
      'Warm and sweet',
      'Young and upbeat',
      'Calm professional',
      'Brisk and efficient',
      'Dry wit',
      'Reassuring',
      'Concierge',
      'Friendly expert',
      'Big-event energy',
      'Quiet minimal',
    ]);
    expect(new Set(starters.map((one) => one.name)).size).toBe(10);
    for (const one of starters) {
      expect(one.bio.length, one.id).toBeGreaterThan(80);
      expect(one.line.length, one.id).toBeGreaterThan(30);
    }
  });

  it("offers the operator's own files first, and says why a broken one is left out", async () => {
    const h = await settingsHome();
    const dir = ownStarterDir(h.home);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'night-shift.yaml'), OWN);
    writeFileSync(join(dir, 'warm-and-sweet.yaml'), OWN.replace('Night shift', 'Our warm one'));
    // A starter is words: a file that asks for a permission is no starter.
    writeFileSync(join(dir, 'pushy.yaml'), `${OWN}may_book: true\n`);
    writeFileSync(join(dir, 'huge.yaml'), `${OWN}# ${'x'.repeat(9000)}\n`);
    symlinkSync('/etc/hostname', join(dir, 'linked.yaml'));
    const { starters, skipped } = readStarters(h.home);
    expect(starters.slice(0, 2).map((one) => one.title)).toEqual(['Night shift', 'Our warm one']);
    expect(starters.filter((one) => one.id === 'warm-and-sweet')).toHaveLength(1);
    expect(skipped.map((one) => one.file).sort()).toEqual(['huge.yaml', 'linked.yaml', 'pushy.yaml']);
    const printed = await h.run(['assistants', 'starters', '--json']);
    expect(printed.code, printed.err).toBe(0);
    expect(printed.out).toContain('Night shift');
  });
});

describe('turns by the week', () => {
  const monday = new Date(2026, 11, 28, 0, 30).getTime();
  const DAY = 86_400_000;

  it('changes on Monday and gives each as many weeks as its weight', () => {
    expect(weekNumber(monday - 3_600_000)).toBe(weekNumber(monday) - 1);
    expect(weekNumber(monday + 6 * DAY)).toBe(weekNumber(monday));
    const weeks = Array.from({ length: 6 }, (_, n) => pickByWeek({ ada: 2, bo: 1 }, monday + n * 7 * DAY));
    expect(weeks.filter((one) => one === 'ada')).toHaveLength(4);
    expect(weeks.filter((one) => one === 'bo')).toHaveLength(2);
    expect(pickByWeek({ ada: 0 }, monday)).toBeUndefined();
  });

  it('is the same assistant for every call of a week, whatever the dice say', () => {
    const role: RolePairing = {
      role: 'studio',
      audience: 'outside',
      defaultAssistant: 'ada',
      allowed: ['bo'],
      derived: false,
      mix: { weights: { ada: 1, bo: 1 }, keepPerContact: false, turn: 'week' },
    };
    const pick = (now: number, random: number) => pickAssistant(role, { now, random: () => random }).assistant;
    expect(new Set([0, 0.4, 0.99].map((random) => pick(monday, random))).size).toBe(1);
    expect(pick(monday, 0.5)).not.toBe(pick(monday + 7 * DAY, 0.5));
  });

  it('is stored with the mix and read back', async () => {
    const h = await settingsHome();
    const person = { confirm: async () => true };
    for (const name of ['ada', 'bo'])
      expect((await h.run(['assistants', 'set', name, '--name', name], person)).code).toBe(0);
    const assign = ['roles', 'assign', 'studio', '--audience', 'outside', '--default', 'ada', '--allow', 'bo'];
    const mix = ['--pick', 'mix', '--weight', 'ada=1', '--weight', 'bo=1', '--keep', 'no'];
    const weekly = await h.run([...assign, ...mix, '--turn', 'week'], person);
    expect(weekly.code, weekly.err).toBe(0);
    const stored = async () => (await readAssistants(h.home)).pairings.find((one) => one.role === 'studio')?.mix;
    expect(await stored()).toEqual({ weights: { ada: 1, bo: 1 }, keepPerContact: false, turn: 'week' });
    expect((await h.run([...assign, ...mix], person)).code).toBe(0);
    expect(await stored()).not.toHaveProperty('turn');
  });
});

describe('what the browser may ask', () => {
  it('imports into the library from one source, and never onto a receptionist', () => {
    const refused = (input: object) => browserRefusal({ name: 'character.import' } as never, input);
    expect(refused({ folder: 'characters/robin' })).toBeUndefined();
    expect(refused({ default: true })).toBeUndefined();
    expect(refused({ folder: 'characters/robin', slug: SLUG })).toMatch(/library only/);
    expect(refused({ folder: 'characters/robin', flayr: 'one' })).toMatch(/library only/);
  });

  it('lists every speech adapter of this build, and tries an unsaved assistant without storing it', async () => {
    phone = await livePhone({});
    const browser = await signInBrowser(phone);
    const listed = await browser.call('voices.providers', { slug: SLUG });
    expect(listed.status).toBe(200);
    expect(listed.body.data.providers.map((one: { id: string }) => one.id).sort()).toEqual(
      ADAPTERS.filter((one) => one.capability === 'tts')
        .map((one) => one.id)
        .sort(),
    );
    const google = listed.body.data.providers.find((one: { id: string }) => one.id === 'tts.google');
    expect(google).toMatchObject({ ready: false, lists_voices: true, takes_style: true });
    expect(google.needs).toHaveLength(1);

    // A starter's words are the operator's text: marked, never in the plain part.
    const starters = await browser.call('assistants.starters', {});
    expect(starters.body.data.starters).toHaveLength(10);
    expect(JSON.stringify(starters.body.data)).not.toContain('How');
    expect(starters.body.untrusted['starters[0].title']).toMatchObject({ text: 'Warm and sweet', source: 'operator' });

    const before = (await browser.call('assistants.list', {})).body;
    const talk = await browser.call('talk.start', {
      slug: SLUG,
      trying: { name: 'Felix', tone: 'Dry and quick.', voice_provider: 'tts.google', voice: 'Puck' },
    });
    expect(talk.status, JSON.stringify(talk.body)).toBe(200);
    expect(JSON.stringify(talk.body.untrusted)).toContain('Felix');
    expect((await browser.call('assistants.list', {})).body).toEqual(before);
    const long = await browser.call('talk.start', { slug: SLUG, trying: { name: 'Felix', tone: 'x'.repeat(500) } });
    expect(long.status).toBe(400);
  });
});
