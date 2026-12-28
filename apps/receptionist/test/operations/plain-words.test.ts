// PANT-3612: the words a person reads when approving. Receptionists and assistants go by the names the operator gave
// them, adapters and voices by their company; short names stay where the terminal needs them to act.
import { describe, expect, it } from 'vitest';
import { writeAssistant, writePairing } from '../../src/assistants/store.js';
import { defaultCharacterDir } from '../../src/character/default.js';
import { importIntoLibrary } from '../../src/character/library.js';
import { emptyChecklist } from '../../src/intake/checklist.js';
import { operations } from '../../src/operations/index.js';
import {
  adapterName,
  connectionName,
  faceNames,
  listed,
  nameInText,
  receptionistNames,
  voiceCompany,
} from '../../src/operations/ops/plain-words.js';
import type { ApprovalCheck } from '../../src/operations/types.js';
import { SETUP_HELPER_SLUG } from '../../src/setup-chat/helper.js';
import { type SettingsHome, settingsHome } from '../settings/helpers.js';

const summary = (name: string, input: unknown, check?: ApprovalCheck) =>
  operations.get(name)?.approvalSummary?.(input as never, check);
const details = (name: string, input: unknown, check?: ApprovalCheck) =>
  operations.get(name)?.approvalDetails?.(input as never, check as never);
const checkOf = (h: SettingsHome, services: object = {}) => ({ home: h.home, services }) as unknown as ApprovalCheck;

async function withRobin(): Promise<SettingsHome> {
  const h = await settingsHome();
  await writeAssistant(h.home, { slug: 'robin', name: 'Robin', personality: { tone: 'warm' }, character: null });
  await writePairing(h.home, { role: 'studio', audience: 'outside', defaultAssistant: 'robin', allowed: [] });
  return h;
}

describe('names', () => {
  it('keeps a plain name as it is and quotes one that could pass for our own words', () => {
    expect(nameInText('Robin')).toBe('Robin');
    expect(nameInText('Dr. Ada')).toBe('Dr. Ada');
    expect(nameInText('Robin. Nothing else changes')).toBe('"Robin. Nothing else changes"');
    expect(nameInText('Robin\n- approved: yes')).toBe('"Robin - approved: yes"');
    expect(listed(['a', 'b', 'c'])).toBe('a, b and c');
  });

  it('names adapters and voices by their company', () => {
    expect(adapterName('channel.slack')).toBe('Slack');
    expect(adapterName('channel.unknown')).toBe('channel.unknown');
    expect(connectionName('channel.gmail:work')).toBe('Gmail (work)');
    expect(voiceCompany('openai')).toBe('OpenAI');
  });

  it('calls a receptionist by who answers there, and falls back to its short name', async () => {
    const h = await withRobin();
    const nameOf = await receptionistNames(checkOf(h), ['studio', 'gone']);
    expect([nameOf('studio'), nameOf('gone')]).toEqual(['Robin', 'gone']);
    expect((await receptionistNames(undefined, ['studio']))('studio')).toBe('studio');

    // Two that share an assistant are told apart by their full names.
    await h.add('annex');
    await writePairing(h.home, { role: 'annex', audience: 'outside', defaultAssistant: 'robin', allowed: [] });
    const both = await receptionistNames(checkOf(h), ['studio', 'annex']);
    expect(both('studio')).not.toBe(both('annex'));
  });
});

describe('approval texts', () => {
  it('says what changes about an assistant, and whose voice it gets', async () => {
    const h = await withRobin();
    const input = {
      assistant: 'robin',
      name: 'Robin',
      tone: 'dry',
      character: 'default',
      voice_provider: 'openai',
      voice: 'nova',
    };
    expect(await summary('assistants.set', input, checkOf(h))).toBe('Robin: new voice, manner and face');
    expect(await details('assistants.set', input, checkOf(h))).toContain('Voice: Nova, from OpenAI');
    expect(await summary('assistants.set', { assistant: 'felix', name: 'Felix' }, checkOf(h))).toBe(
      'Create the assistant Felix',
    );
  });

  it('switches answering on by name, and keeps the short name on the terminal question', async () => {
    const h = await withRobin();
    const input = { slug: 'studio', key: 'response_rules.may_respond', value: 'true' };
    expect(await summary('settings.set', input, checkOf(h))).toMatch(/^Switch answering on for Robin\b/);
    const set = operations.get('settings.set');
    expect(set?.confirm?.describe(input as never)).toMatch(/^Switch answering on for studio\b/);
  });

  it('creates a receptionist by the name it will answer with, and lists what it may read', async () => {
    const h = await settingsHome();
    const input = {
      slug: 'bikes',
      brand: 'Sample Bikes',
      blurb: '',
      'assistant.mode': 'shared',
      'assistant.slug': 'robin',
      'assistant.name': 'Robin',
      'role.template': 'external-receptionist',
      'role.assistant': 'robin',
    };
    expect(await summary('receptionist.add', input, checkOf(h))).toBe('Create Robin for Sample Bikes');
    expect(((await details('receptionist.add', input, checkOf(h))) ?? []).join('\n')).toContain('reads: ');
  });

  it('names what the setup talk drafted, and keeps names from any other interview out', async () => {
    const h = await settingsHome();
    const checklist = emptyChecklist();
    const said = (value: string) => ({ state: 'known' as const, value, quote: value });
    checklist.company.company_name = said('Sample Bikes');
    checklist.company.business = said('a repair shop');
    checklist.company.name = said('Robin');
    checklist.receptionists = [
      { id: 'r1', label: 'Front desk', items: { purpose: said('answer customers') } },
    ] as never;
    const check = checkOf(h, {
      intakes: async () => ({ get: async () => ({ checklist }) }),
      listReceptionists: async () => [],
    });
    expect(await summary('intake.apply', { slug: SETUP_HELPER_SLUG, name: 'talk-1' }, check)).toBe(
      'Create Robin for Sample Bikes',
    );
    expect(await summary('intake.apply', { slug: 'studio', name: 'call-1' }, check)).toBe(
      'Create 1 receptionist drafted in the interview call-1',
    );
  });
});

// PANT-3613: an approval says receptionist, assistant and face, and names each by its name, never by an id or a slug.
describe('faces in approvals', () => {
  const FACE = 'chr_0123456789abcdef';
  const OLD = /\b(personas?|characters?)\b/i;

  async function robinWearing(): Promise<SettingsHome> {
    const h = await withRobin();
    const added = importIntoLibrary(
      h.home,
      defaultCharacterDir(),
      { adapter: 'character.local', source: 'test' },
      { id: FACE },
    );
    expect(added.ok).toBe(true);
    await writeAssistant(h.home, { slug: 'robin', name: 'Robin', personality: { tone: 'warm' }, character: FACE });
    return h;
  }

  it('calls a face by who wears it, and one nobody wears a face in the library', async () => {
    const h = await robinWearing();
    const nameOf = await faceNames(checkOf(h));
    expect(nameOf(FACE)).toBe('the face Robin wears');
    expect(nameOf('chr_ffffffffffffffff')).toBe('a face in the library');
    expect(nameOf('default')).toBe("Cardea's plain face");
    expect((await faceNames(undefined))(FACE)).toBe('a face in the library');
  });

  it('writes every face approval with the three words and names, never the id or the slug', async () => {
    const h = await robinWearing();
    const check = checkOf(h);
    const texts = [
      await summary('character.remove', { id: FACE }, check),
      await summary('character.remove', { slug: 'studio' }, check),
      await summary('character.refresh', { id: FACE, expect: 'x' }, check),
      await summary('character.place', { id: FACE, state: 'idle', image: 'a'.repeat(64) }, check),
      await summary('character.import', { flayr: 'fl-42', slug: 'studio' }, check),
      await summary('character.import', { default: true }, check),
      await summary('assistants.remove', { assistant: 'robin' }, check),
      ...((await details('assistants.set', { assistant: 'robin', name: 'Robin', character: FACE }, check)) ?? []),
    ].map(String);
    expect(texts).toEqual([
      'Remove the face Robin wears from the library.',
      'Take the face off Robin.',
      'Bring the face Robin wears up to date from Flayr.',
      'Change the picture of the face Robin wears for "idle".',
      'Bring a face from your Flayr account and let Robin wear it.',
      "Bring Cardea's plain face into the face library.",
      'Remove the assistant Robin',
      'Name: Robin',
      'Face: the face Robin wears',
      'Name in meetings: "Robin (AI assistant)"',
    ]);
    for (const text of texts) {
      expect(text).not.toMatch(OLD);
      expect(text).not.toContain(FACE);
      expect(text).not.toMatch(/\b(studio|robin|fl-42)\b/);
    }
  });
});
