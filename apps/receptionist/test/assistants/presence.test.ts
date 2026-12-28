// PANT-3338 (D108): an assistant carries its own voice, meeting name and look to every role it holds. One
// assistant on two roles speaks with the same voice and shows the same name in a meeting on both, whatever
// the roles' own speech settings say; a role with no pairing keeps its own.
import type { ResolverChoice } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { TTS_GOOGLE_ID } from '../../src/adapters/tts/google.js';
import { meetingNamesOf, pairedPresence, presenceOf } from '../../src/assistants/presence.js';
import { readAssistants } from '../../src/assistants/store.js';
import { defaultCharacterDir } from '../../src/character/default.js';
import { importCharacterFromFolder } from '../../src/character/store.js';
import { meetingBotVoiceFrom, withCharacterVoice } from '../../src/character/voice.js';
import { meetingDisplayName } from '../../src/meetings/runner.js';
import { settingsHome } from '../settings/helpers.js';

const person = { confirm: async () => true };

// Each role has its own stored speech settings; the assistant's voice replaces them on both.
const STORED_TTS: Record<string, ResolverChoice> = {
  studio: { adapterId: TTS_GOOGLE_ID, settings: { model: 'gemini-3.8-flash-tts', voice: 'Kore' }, revision: 3 },
  team: { adapterId: TTS_GOOGLE_ID, settings: { model: 'gemini-3.8-pro-tts', voice: 'Puck' }, revision: 7 },
};
const storedChoose = (scopeId: string, capability: string): ResolverChoice | null =>
  capability === 'tts' ? (STORED_TTS[scopeId] ?? null) : null;

/** The names a role shows and speaks by in a meeting, decided as `meetings-live` decides them. */
async function meetingNamesFor(home: string, role: string): Promise<{ shown: string; spoken: string }> {
  const names = meetingNamesOf(await pairedPresence(home as never, role), () => ({
    receptionistName: `${role} own name`,
    displayName: undefined,
  }));
  return { shown: meetingDisplayName(names.receptionistName, names.displayName), spoken: names.receptionistName };
}

async function twoRoles() {
  const h = await settingsHome();
  await h.add('team');
  const run = async (...argv: string[]) => {
    const r = await h.run(argv, person);
    expect(r.err, argv.join(' ')).toBe('');
    return r.out;
  };
  return { h, run };
}

describe('an assistant on two roles', () => {
  it('speaks with the same voice and shows the same name in a meeting on both', async () => {
    const { h, run } = await twoRoles();
    await run(
      'assistants',
      'set',
      'ada',
      '--name',
      'Ada',
      '--voice-provider',
      'google',
      '--voice-model',
      'gemini-3.8-flash-tts',
      '--voice',
      'Charon',
      '--voice-instructions',
      'Calm and unhurried.',
      '--meeting-name',
      'Ada from Example Studio',
    );
    // Both outside: one assistant for all roles crosses no wall.
    await run('roles', 'assign', 'studio', '--audience', 'outside', '--default', 'ada');
    await run('roles', 'assign', 'team', '--audience', 'outside', '--default', 'ada');

    const stored = (await readAssistants(h.home)).assistants.find((a) => a.slug === 'ada');
    expect(stored).toMatchObject({
      meetingName: 'Ada from Example Studio',
      voice: {
        provider: 'google',
        model: 'gemini-3.8-flash-tts',
        voice: 'Charon',
        instructions: 'Calm and unhurried.',
      },
    });

    // The voice callers hear.
    const choose = withCharacterVoice(h.home, storedChoose);
    const studio = await choose('studio', 'tts');
    const team = await choose('team', 'tts');
    for (const choice of [studio, team]) {
      expect(choice?.adapterId).toBe(TTS_GOOGLE_ID);
      expect(choice?.settings).toMatchObject({ model: 'gemini-3.8-flash-tts', voice: 'Charon' });
    }
    expect(team?.settings).toEqual(studio?.settings);

    // The voice the meeting bot speaks with.
    const studioPresence = await pairedPresence(h.home, 'studio');
    const teamPresence = await pairedPresence(h.home, 'team');
    expect(meetingBotVoiceFrom(teamPresence?.voice)).toEqual(meetingBotVoiceFrom(studioPresence?.voice));
    expect(meetingBotVoiceFrom(studioPresence?.voice)).toMatchObject({ voiceName: 'Charon' });

    // The name shown and spoken in a meeting.
    expect(await meetingNamesFor(h.home, 'studio')).toEqual({ shown: 'Ada from Example Studio', spoken: 'Ada' });
    expect(await meetingNamesFor(h.home, 'team')).toEqual(await meetingNamesFor(h.home, 'studio'));
  });

  it('shows "name (AI assistant)" on both when it has no meeting name, and leaves an unpaired role its own', async () => {
    const { h, run } = await twoRoles();
    // The bundled default character, which has no voice, from the install's library.
    importCharacterFromFolder(h.home, 'studio', defaultCharacterDir(), { adapter: 'default', source: 'default' });
    await run('assistants', 'set', 'bo', '--name', 'Bo', '--character', 'default');
    await run('roles', 'assign', 'studio', '--audience', 'outside', '--default', 'bo');

    expect(await meetingNamesFor(h.home, 'studio')).toEqual({ shown: meetingDisplayName('Bo'), spoken: 'Bo' });
    // Its look is the character it wears.
    expect((await pairedPresence(h.home, 'studio'))?.characterId).toBe('default');

    // The team role is not paired: its own name and its own speech settings.
    expect(await pairedPresence(h.home, 'team')).toBeUndefined();
    expect(await meetingNamesFor(h.home, 'team')).toEqual({
      shown: meetingDisplayName('team own name'),
      spoken: 'team own name',
    });
    expect(await withCharacterVoice(h.home, storedChoose)('team', 'tts')).toEqual(STORED_TTS.team);
    // Bo has no voice of its own and the studio character none either: the studio's settings stand.
    expect(await withCharacterVoice(h.home, storedChoose)('studio', 'tts')).toEqual(STORED_TTS.studio);
  });
});

// PANT-3707: choosing a voice by name dropped how the character speaks.
describe('a voice of its own on a character that says how to speak', () => {
  const worn = { manifest: { voice: { provider: 'google', voice: 'Kore', instructions: 'Bouncy.' } } };
  const spoken = (voice?: object) =>
    presenceOf({ slug: 'ada', name: 'Ada', character: 'chr', voice } as never, () => worn as never).voice;

  it('keeps the way of speaking, unless it has its own or another provider speaks', () => {
    expect(spoken()).toEqual(worn.manifest.voice);
    expect(spoken({ provider: 'tts.google', voice: 'Puck' })).toEqual({
      provider: 'tts.google',
      voice: 'Puck',
      instructions: 'Bouncy.',
    });
    expect(spoken({ provider: 'google', voice: 'Puck', instructions: 'Calm.' })?.instructions).toBe('Calm.');
    expect(spoken({ provider: 'xai', voice: 'ara' })?.instructions).toBeUndefined();
  });
});
