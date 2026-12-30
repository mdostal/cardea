// D79, D27, PANT-4293: the room sound operations are on every surface but `upload`, which the page alone has;
// the CLI commands are thin wrappers over them, `room_sound.add` waits for a person, and `room_sound.set`
// stores the same keys `settings.set` does. A preview never spends anything without being told to.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Command } from 'commander';
import { describe, expect, it } from 'vitest';
import {
  ROOM_SOUND_CLIPS_ID,
  ROOM_SOUND_PATHS,
  roomSoundClipsDescriptor,
} from '../../src/adapters/room-sound/clips.js';
import { createProgram } from '../../src/cli/program.js';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { EXCLUSIONS } from '../../src/control/exclusions.js';
import { createMcpServer } from '../../src/control/mcp/server.js';
import { coreServices } from '../../src/core/init.js';
import type { HomePath } from '../../src/home/resolve.js';
import { createOperatorServer } from '../../src/http/operator.js';
import { backupReceptionist, restoreReceptionist } from '../../src/lifecycle/backup-restore.js';
import { operationOf } from '../../src/operations/commander.js';
import { createOperationContext } from '../../src/operations/context.js';
import { operations } from '../../src/operations/index.js';
import { listRoomSoundClips, openRoomSound } from '../../src/room-sound/clips.js';
import { readWav, writeWav } from '../../src/room-sound/pcm.js';
import { captureLogger, TOKEN } from '../http/support.js';
import { settingsHome } from '../settings/helpers.js';

const OPS = ['room_sound.show', 'room_sound.set', 'room_sound.preview', 'room_sound.add', 'room_sound.remove'] as const;
const UPLOAD = 'room_sound.upload';

function cliLeaves(command: Command, path: string[] = []): { path: string; op: string | undefined }[] {
  if (command.commands.length === 0)
    return path.length === 0 ? [] : [{ path: path.join(' '), op: operationOf(command) }];
  return command.commands.flatMap((sub) => cliLeaves(sub, [...path, sub.name()]));
}

describe('room sound operations on every surface (D79, D27)', () => {
  it('are one command, one route and one MCP tool each; the upload is a route only', async () => {
    const program = createProgram({
      registry: operations,
      services: {} as never,
      env: {},
      stdout: () => undefined,
      stderr: () => undefined,
      setExitCode: () => undefined,
    });
    expect(cliLeaves(program).filter((leaf) => leaf.path.startsWith('room_sound '))).toEqual([
      { path: 'room_sound show', op: 'room_sound.show' },
      { path: 'room_sound set', op: 'room_sound.set' },
      { path: 'room_sound add', op: 'room_sound.add' },
      { path: 'room_sound preview', op: 'room_sound.preview' },
      { path: 'room_sound remove', op: 'room_sound.remove' },
    ]);

    const home = join(tmpdir(), 'cardea-room-sound-surfaces-stub') as HomePath;
    const routes = new Set<string>();
    const server = createOperatorServer({
      version: 'test',
      host: '127.0.0.1',
      port: 0,
      logger: captureLogger().log,
      api: { readToken: async () => TOKEN, listReceptionists: async () => [] },
      control: createApiPlugin(operations, { home, services: {} as never }),
    });
    server.addHook('onRoute', (route) => {
      if (route.url.startsWith('/api/v1/operations/room_sound.'))
        routes.add(route.url.slice('/api/v1/operations/'.length));
    });
    await server.ready();
    const full = createMcpServer(operations, { home, services: {} as never }, { scope: 'full' });
    const readOnly = createMcpServer(operations, { home, services: {} as never });
    try {
      expect([...routes].sort()).toEqual([...OPS, UPLOAD].sort());
      expect(full.operations.map((op) => op.name).filter((name) => name.startsWith('room_sound.'))).toEqual([...OPS]);
      expect(readOnly.operations.map((op) => op.name).filter((name) => name.startsWith('room_sound.'))).toEqual([
        'room_sound.show',
      ]);
    } finally {
      await full.close();
      await readOnly.close();
      await server.close();
    }

    for (const name of OPS) {
      expect(operations.get(name)?.surfaces).toEqual({ cli: true, api: true, mcp: true });
      expect(EXCLUSIONS.map((one) => one.name)).not.toContain(name);
    }
    expect(operations.get(UPLOAD)?.surfaces).toEqual({ cli: false, api: true, mcp: false });
    expect(EXCLUSIONS.find((one) => one.name === UPLOAD)?.why_not_mcp).toMatch(/tool call/);
    // What belongs to the whole install is not for a token limited to one receptionist.
    for (const name of [UPLOAD, 'room_sound.remove']) expect(operations.get(name)?.installWide).toBe(true);
    expect(operations.get('room_sound.show')).toMatchObject({ mutates: false, scopes: ['read'] });
    expect(operations.get('room_sound.set')).toMatchObject({ mutates: true, scopes: ['write'] });
    // add reads a path on this machine: a person approves it, and no script can stand in for them.
    const add = operations.get('room_sound.add');
    expect(add).toMatchObject({ class: 'approval_required', mutates: true });
    expect(add?.confirm?.scriptable).toBe(false);
  });
});

describe('cardea room_sound (D79)', () => {
  it('sets the choice, the kinds and the level, shows them, and writes the audit rows settings.set would', async () => {
    const h = await settingsHome();
    const set = await h.run([
      'room_sound',
      'set',
      'studio',
      '--choice',
      'random',
      '--kinds',
      'home,office',
      '--level',
      '-36',
    ]);
    expect(set.err).toBe('');
    expect(set.code).toBe(0);
    expect((await h.stored('studio')).document).toMatchObject({
      room_sound: { choice: 'random', kinds: ['home', 'office'], level_dbfs: -36 },
    });
    // The audit rows name the keys (these values are not on the audit's value list).
    expect((await h.audit('studio')).filter((row) => row.seeded !== 1).map((row) => row.setting_key)).toEqual([
      'room_sound.kinds',
      'room_sound.level_dbfs',
      'room_sound.choice',
    ]);

    const shown = await h.run(['room_sound', 'show', 'studio', '--json']);
    expect(JSON.parse(shown.out)).toMatchObject({
      receptionist: 'studio',
      choice: 'random',
      kinds: 'home,office',
      level_dbfs: -36,
    });
    expect(JSON.parse(shown.out).clips).toHaveLength(4);

    // The same key through settings.set lands in the same place.
    expect((await h.run(['settings', 'set', 'studio', 'room_sound.choice', 'none'])).code).toBe(0);
    expect((await h.stored('studio')).document).toMatchObject({ room_sound: { choice: 'none' } });
  });

  it('refuses a bad value and changes nothing', async () => {
    const h = await settingsHome();
    const before = await h.stored('studio');
    const bad = [
      ['--choice', 'airport'],
      ['--kinds', 'home,airport'],
      ['--level', '-5'],
      ['--level', 'loud'],
      // One bad value refuses the good one beside it too.
      ['--choice', 'office', '--level', '-5'],
    ];
    for (const args of bad) {
      const result = await h.run(['room_sound', 'set', 'studio', ...args]);
      expect(result.code, args.join(' ')).not.toBe(0);
    }
    expect((await h.run(['room_sound', 'set', 'studio'])).err).toMatch(/at least one of/);
    expect(await h.stored('studio')).toEqual(before);
    expect((await h.audit('studio')).filter((row) => row.seeded !== 1)).toEqual([]);
  });

  it('adds an operator clip to the install only after a person says yes', async () => {
    const h = await settingsHome();
    const file = join(process.env.CARDEA_HOME ?? '', 'my-room.wav');
    const samples = new Int16Array(16000 * 10);
    for (let i = 0; i < samples.length; i++) samples[i] = Math.round(2000 * Math.sin(i / 9));
    writeFileSync(file, writeWav(samples, 16000));

    const declined = await h.run(['room_sound', 'add', file, '--kind', 'home'], {
      isTerminal: true,
      confirm: async () => false,
    });
    expect(declined.code).not.toBe(0);
    expect(listRoomSoundClips(h.home).filter((clip) => clip.source === 'operator')).toEqual([]);

    const added = await h.run(['room_sound', 'add', file, '--kind', 'home'], {
      isTerminal: true,
      confirm: async () => true,
    });
    expect(added.err).toBe('');
    expect(added.code).toBe(0);
    const mine = listRoomSoundClips(h.home).filter((clip) => clip.source === 'operator');
    expect(mine).toMatchObject([{ kind: 'home', name: 'my-room.wav' }]);
    // In the install, never in the repository.
    expect(mine[0]?.path.startsWith(h.home)).toBe(true);
  });
});

/** Ten seconds of a hum, as the page sends a recording. */
const hum = () =>
  writeWav(
    Int16Array.from({ length: 16_000 * 10 }, (_, i) => Math.round(2000 * Math.sin(i / 9))),
    16_000,
  );

describe('sounds of one’s own and hearing them (PANT-4293)', () => {
  /** Runs one operation as the operator API does, past the approval. */
  const calls = (h: Awaited<ReturnType<typeof settingsHome>>, services: Record<string, unknown> = {}) => {
    const ctx = createOperationContext({
      home: h.home,
      via: 'api',
      actor: 'operator',
      services: { ...coreServices, ...h.mechanism.services, ...h.service, ...services } as never,
    });
    return async (name: string, input: unknown) => {
      const op = operations.get(name);
      if (!op) throw new Error(name);
      return op.handler(ctx, op.input.parse(input)) as Promise<Record<string, unknown>>;
    };
  };

  it('keeps an uploaded sound privately in the install, plays it when chosen, and deletes it', async () => {
    const h = await settingsHome();
    const call = calls(h);
    expect(await call('room_sound.upload', { name: '../My kitchen!', audio: hum().toString('base64') })).toMatchObject({
      kind: 'own',
      name: 'my-kitchen.wav',
      seconds: 10,
    });
    const kept = join(h.home, 'room-sound', 'own', 'my-kitchen.wav');
    expect(statSync(kept).mode & 0o777).toBe(0o600);
    await call('room_sound.set', { slug: 'studio', choice: 'own' });
    expect(openRoomSound(h.home, { choice: 'own', kinds: [], level_dbfs: -46 }, 8000)?.clip.path).toBe(kept);

    await expect(call('room_sound.upload', { name: 'x', audio: 'bm90IGF1ZGlv' })).rejects.toThrow(/not a WAV file/);
    await expect(call('room_sound.upload', { name: 'x', audio: 'not base64!' })).rejects.toThrow();
    await expect(call('room_sound.remove', { name: 'other' })).rejects.toThrow(/no sound of your own/);
    await expect(call('room_sound.remove', { name: '../../../instance' })).rejects.toThrow(/no sound of your own/);
    expect(await call('room_sound.remove', { name: 'my-kitchen.wav' })).toMatchObject({ removed: true, left: 0 });
    expect(existsSync(kept)).toBe(false);
  });

  it('sets each receptionist to its own sound, and refuses a name that is taken', async () => {
    const h = await settingsHome();
    const call = calls(h);
    for (const name of ['kitchen', 'yard']) await call('room_sound.upload', { name, audio: hum().toString('base64') });
    const refused = call('room_sound.upload', { name: 'Kitchen', audio: hum().toString('base64') });
    await expect(refused).rejects.toThrow(/already a sound with this name/);

    // Set to own before one could be named: any of them.
    await h.storeBlock('studio', 'room_sound', { choice: 'own' });
    expect(await call('room_sound.show', { slug: 'studio' })).toMatchObject({ choice: 'own', own: 'any' });
    expect(await call('room_sound.set', { slug: 'studio', own: 'yard' })).toMatchObject({ own: 'yard.wav' });
    expect((await h.stored('studio')).document).toMatchObject({ room_sound: { choice: 'own', own: 'yard.wav' } });
    expect(await call('room_sound.preview', { slug: 'studio', sound: 'own', alone: true, audio: true })).toMatchObject({
      name: 'yard.wav',
    });
    await expect(call('room_sound.set', { slug: 'studio', own: 'attic' })).rejects.toThrow(/no sound of your own/);
    expect((await h.run(['room_sound', 'set', 'studio', '--own', 'any'])).code).toBe(0);
    expect((await h.stored('studio')).document).toMatchObject({ room_sound: { choice: 'own' } });
    expect((await h.stored('studio')).document).not.toHaveProperty('room_sound.own');
  });

  it('lets a preview use a sample that is here, and never makes one without being told', async () => {
    const h = await settingsHome();
    let spoken = 0;
    const speech = async () => ({
      formats: ['mp3', 'wav'],
      speak: async ({ format }: { format: string }) => {
        spoken += 1;
        expect(format).toBe('wav');
        return { format: 'wav', audio: new Uint8Array(hum()) };
      },
    });
    const call = calls(h, { speech });
    const asked = { slug: 'studio', sound: 'fan', voice: { provider: 'tts.google', voice: 'Kore' }, audio: true };
    expect(await call('room_sound.preview', asked)).toMatchObject({ voice: 'needed', audio: null });
    expect(await call('room_sound.preview', { ...asked, alone: true })).toMatchObject({ voice: 'none', seconds: 10 });
    expect(spoken).toBe(0);
    expect(await call('room_sound.preview', { ...asked, make_voice: true })).toMatchObject({
      voice: 'spoken',
      used_voice_service: true,
      level_dbfs: -46,
      audio: expect.stringMatching(/^data:audio\/wav;base64,/),
    });
    // From now on it is free, at any level, under any sound, whatever the sample says.
    for (const more of [{ level: -40 }, { sound: 'office' }, { make_voice: true }]) {
      expect(await call('room_sound.preview', { ...asked, ...more })).toMatchObject({
        voice: 'spoken',
        used_voice_service: false,
      });
    }
    expect(spoken).toBe(1);
    // Another voice has no sample; one whose name only begins alike neither.
    expect(
      await call('room_sound.preview', { ...asked, voice: { provider: 'tts.google', voice: 'Kor' } }),
    ).toMatchObject({ voice: 'needed' });
    await expect(call('room_sound.preview', { ...asked, level: -5 })).rejects.toThrow(/-60 to -36/);
    await expect(call('room_sound.preview', { ...asked, sound: 'own' })).rejects.toThrow(/no such sound/);
    // It changed nothing about the receptionist.
    expect(await call('room_sound.show', { slug: 'studio' })).toMatchObject({ choice: 'none', level_dbfs: -46 });
  });

  it('writes a file at the terminal, where nothing plays by itself', async () => {
    const h = await settingsHome();
    const heard = await h.run(['room_sound', 'preview', 'studio', 'office', '--level', '-50', '--json']);
    expect(heard.err).toBe('');
    const { file, voice, level_dbfs: level } = JSON.parse(heard.out);
    expect([voice, level]).toEqual(['none', -50]);
    expect(readWav(readFileSync(file)).sampleRate).toBe(8000);
  });

  it('takes the own sounds a receptionist plays into its backup, and back into an install without them', async () => {
    const h = await settingsHome();
    const call = calls(h);
    await call('room_sound.upload', { name: 'kitchen', audio: hum().toString('base64') });
    const kept = join(h.home, 'room-sound', 'own', 'kitchen.wav');
    const bytes = readFileSync(kept);
    const backup = async (hour: number) => {
      const made = await backupReceptionist(h.home, {
        slug: 'studio' as never,
        to: join(h.home, 'backups'),
        via: 'cli',
        now: new Date(Date.UTC(2026, 11, 29, hour)),
      });
      if (!made.ok) throw new Error(made.reason);
      return made.backupDir;
    };
    expect(existsSync(join(await backup(1), 'room-sound'))).toBe(false);
    await call('room_sound.set', { slug: 'studio', choice: 'own' });
    const from = await backup(2);
    rmSync(kept);
    const restored = await restoreReceptionist(h.home, {
      from,
      asSlug: 'copy' as never,
      via: 'cli',
      actor: 'operator',
    });
    expect(restored.ok).toBe(true);
    expect(readFileSync(kept).equals(bytes)).toBe(true);
    expect(existsSync(join(h.home, 'receptionists', 'copy', 'room-sound'))).toBe(false);
  });

  it('takes only the chosen own sound into a backup, and both of two files with one name', async () => {
    const h = await settingsHome();
    const call = calls(h);
    for (const name of ['kitchen', 'yard']) await call('room_sound.upload', { name, audio: hum().toString('base64') });
    for (const old of ['traffic', 'music']) {
      mkdirSync(join(h.home, 'room-sound', old), { recursive: true });
      writeFileSync(join(h.home, 'room-sound', old, 'room.wav'), old);
    }
    const kept = async (hour: number) => {
      const made = await backupReceptionist(h.home, {
        slug: 'studio' as never,
        to: join(h.home, 'backups'),
        via: 'cli',
        now: new Date(Date.UTC(2026, 11, 29, hour)),
      });
      if (!made.ok) throw new Error(made.reason);
      return join(made.backupDir, 'room-sound');
    };
    await call('room_sound.set', { slug: 'studio', choice: 'own', own: 'yard' });
    expect(readdirSync(join(await kept(1), 'own'))).toEqual(['yard.wav']);
    await call('room_sound.set', { slug: 'studio', choice: 'fan' });
    const fans = join(await kept(2), 'fan');
    expect(readdirSync(fans).map((name) => [name, readFileSync(join(fans, name), 'utf8')])).toEqual([
      ['room-music.wav', 'music'],
      ['room.wav', 'traffic'],
    ]);
  });

  it('lowers a level a script set before the update, and says so', async () => {
    const h = await settingsHome();
    const set = await h.run(['room_sound', 'set', 'studio', '--level', '-30', '--json']);
    expect(set.code).toBe(0);
    const note = 'The level -30 is louder than a room sound may be now. It was lowered to -36.';
    expect(JSON.parse(set.out)).toMatchObject({ level_dbfs: -36, note });
    const same = await h.run(['settings', 'set', 'studio', 'room_sound.level_dbfs', '-30']);
    expect(same.code).toBe(0);
    expect(same.out).toContain(note);
    expect(
      JSON.parse((await h.run(['room_sound', 'set', 'studio', '--level', '-40', '--json'])).out).note,
    ).toBeUndefined();
  });

  it('an install from before the update keeps working: the nearest bed, no louder than allowed', async () => {
    const h = await settingsHome();
    await h.storeBlock('studio', 'room_sound', { choice: 'call_centre', kinds: ['traffic', 'home'], level_dbfs: -30 });
    const shown = await h.run(['room_sound', 'show', 'studio', '--json']);
    expect(JSON.parse(shown.out)).toMatchObject({ choice: 'office', kinds: 'fan,home', level_dbfs: -36 });
    // A script written for the old names goes on as well.
    expect((await h.run(['room_sound', 'set', 'studio', '--choice', 'traffic'])).code).toBe(0);
    expect((await h.stored('studio')).document).toMatchObject({
      room_sound: { choice: 'fan', kinds: ['fan', 'home'], level_dbfs: -36 },
    });
  });
});

describe('the room_sound.clips adapter (D79)', () => {
  it('is a first-party adapter with no secret that says where room sound plays and where it cannot', async () => {
    expect(roomSoundClipsDescriptor).toMatchObject({ id: ROOM_SOUND_CLIPS_ID, firstParty: true, secrets: [] });
    const notes = await roomSoundClipsDescriptor.doctor?.({} as never);
    const text = (notes ?? []).map((note) => note.message).join('\n');
    for (const line of [...ROOM_SOUND_PATHS.plays, ...ROOM_SOUND_PATHS.silent]) expect(text).toContain(line);
    expect(ROOM_SOUND_PATHS.plays.join(' ')).toMatch(/Plivo/);
    expect(ROOM_SOUND_PATHS.plays.join(' ')).toMatch(/Google Meet/);
    expect(ROOM_SOUND_PATHS.silent.join(' ')).toMatch(/Twilio/);
    expect(ROOM_SOUND_PATHS.plays.join(' ')).toMatch(/LiveKit/);
    expect(ROOM_SOUND_PATHS.silent.join(' ')).toMatch(/talk page/);
  });
});
