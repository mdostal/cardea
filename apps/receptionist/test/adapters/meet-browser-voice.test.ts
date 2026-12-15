// S9.21: Given a character with voice Puck on Gemini, When the meeting joiner is added,
// Then the printed command carries the voice arguments and an env file, and no key is on the command line.
// Also verifies `cardea doctor` reports when the running bot speaks with another voice than the character's.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Secret } from '@cardea/conversation';
import { afterEach, describe, expect, it } from 'vitest';
import { checkBot, meetBrowserDescriptor } from '../../src/adapters/channel/meet-browser/descriptor.js';
import { MEET_BROWSER_ID, setupText, startCommand } from '../../src/adapters/channel/meet-browser/settings.js';
import { importCharacterFromFolder, readInstalledCharacter } from '../../src/character/store.js';
import { meetingBotVoiceOf, removeMeetingBotEnvFile, writeMeetingBotEnvFile } from '../../src/character/voice.js';
import type { HomePath } from '../../src/home/resolve.js';
import { fakeMeetBot } from '../support/fake-meet-bot.js';

/** Minimal valid 1x1 PNG bytes. */
const PNG_1X1 = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
);

const tempDirs: string[] = [];
const closers: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0)) await close();
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

describe('S9.21 meeting browser bot character voice and doctor check', () => {
  it('prints voice args and a 0600 env file under home with no key on the command line', async () => {
    const home = makeTempDir('cardea-voice-home-') as HomePath;
    mkdirSync(join(home, 'receptionists'), { recursive: true });
    const charSrc = makeTempDir('cardea-voice-char-');
    writeFileSync(join(charSrc, 'idle.png'), PNG_1X1);
    writeFileSync(
      join(charSrc, 'character.yaml'),
      [
        'format_version: 1',
        'name: Puck Desk',
        'states:',
        '  idle: idle.png',
        'voice:',
        '  provider: google',
        '  model: gemini-2.5-flash-preview-tts',
        '  voice: Puck',
        '  instructions: Crisp and welcoming.',
      ].join('\n'),
    );

    const imported = importCharacterFromFolder(home, 'studio', charSrc, {
      adapter: 'character.local',
      source: charSrc,
    });
    expect(imported.ok).toBe(true);

    const installed = readInstalledCharacter(home, 'studio');
    const spec = meetingBotVoiceOf(installed);
    expect(spec).toEqual({
      provider: 'google',
      voiceName: 'Puck',
      modelName: 'gemini-2.5-flash-preview-tts',
    });

    const secretValue = 'test-google-speech-secret-value-99';
    const envFile = writeMeetingBotEnvFile(home, 'studio', Secret.from(secretValue));

    // Env file lives under home, is 0600, and holds the key.
    expect(envFile.startsWith(home)).toBe(true);
    expect(statSync(envFile).mode & 0o777).toBe(0o600);
    const envContent = readFileSync(envFile, 'utf8');
    expect(envContent).toContain(`GOOGLE_API_KEY=${secretValue}`);

    if (spec === undefined) throw new Error('expected meeting bot voice spec');
    const voiceConfig = { ...spec, envFile };
    const cmd = startCommand('http://127.0.0.1:8765', voiceConfig);
    expect(cmd).toContain('--tts google');
    expect(cmd).toContain('--tts-arg voice_name=Puck');
    expect(cmd).toContain('--tts-arg model_name=gemini-2.5-flash-preview-tts');
    expect(cmd).toContain(`--env-file ${envFile}`);
    expect(cmd).not.toContain(secretValue);

    const text = setupText('http://127.0.0.1:8765', voiceConfig);
    expect(text).toContain(cmd);
    expect(text).toContain('nothing callers say');
    expect(text).not.toContain(secretValue);

    // Descriptor create wires setup() with the resolved voice.
    const descriptor = meetBrowserDescriptor({ resolveVoice: () => voiceConfig });
    const channel = (await descriptor.create({ id: 'studio' } as Parameters<typeof descriptor.create>[0], {})) as {
      setup(): string;
    };
    expect(channel.setup()).toContain(
      '--tts google --tts-arg voice_name=Puck --tts-arg model_name=gemini-2.5-flash-preview-tts',
    );
    expect(channel.setup()).not.toContain(secretValue);

    // Cleanup helper removes the env file.
    removeMeetingBotEnvFile(home, 'studio');
    expect(() => statSync(envFile)).toThrow();
  });

  it('reports in doctor when the running bot speaks with another voice than the character', async () => {
    const home = makeTempDir('cardea-voice-doc-') as HomePath;
    mkdirSync(join(home, 'receptionists', 'studio'), { recursive: true });
    const envFile = writeMeetingBotEnvFile(home, 'studio', Secret.from('test-key-doctor'));

    const bot = fakeMeetBot();
    bot.tts = { provider: 'google', voice_name: 'Kore', model_name: 'gemini-3.8-flash-tts' };
    const served = await bot.listen();
    closers.push(() => served.close());

    const expectedVoice = {
      provider: 'google' as const,
      voiceName: 'Puck',
      modelName: 'gemini-2.5-flash-preview-tts',
      envFile,
    };

    const mismatch = await checkBot(served.url, 'reachable', bot.openWire, expectedVoice);
    expect(mismatch.ok).toBe(false);
    if (!mismatch.ok) {
      expect(mismatch.reason).toContain('Kore');
      expect(mismatch.reason).toContain('Puck');
      expect(mismatch.fix).toContain('docker stop cardea-meeting-bot');
      expect(mismatch.fix).toContain(
        '--tts google --tts-arg voice_name=Puck --tts-arg model_name=gemini-2.5-flash-preview-tts',
      );
      expect(mismatch.fix).toContain(`--env-file ${envFile}`);
    }

    // Once the running bot matches the character's voice, doctor passes.
    bot.tts = { provider: 'google', voice_name: 'Puck', model_name: 'gemini-2.5-flash-preview-tts' };
    const matched = await checkBot(served.url, 'reachable', bot.openWire, expectedVoice);
    expect(matched).toEqual({ ok: true });
    expect(MEET_BROWSER_ID).toBe('channel.meet-browser');
  });
});
