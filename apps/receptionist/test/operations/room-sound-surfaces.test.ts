// D79, D27: the three room sound operations are on every surface with nothing excluded, the CLI
// commands are thin wrappers over them, `room_sound.add` waits for a person, and `room_sound.set`
// stores the same keys `settings.set` does.
import { writeFileSync } from 'node:fs';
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
import type { HomePath } from '../../src/home/resolve.js';
import { createOperatorServer } from '../../src/http/operator.js';
import { operationOf } from '../../src/operations/commander.js';
import { operations } from '../../src/operations/index.js';
import { listRoomSoundClips } from '../../src/room-sound/clips.js';
import { writeWav } from '../../src/room-sound/pcm.js';
import { captureLogger, TOKEN } from '../http/support.js';
import { settingsHome } from '../settings/helpers.js';

const OPS = ['room_sound.show', 'room_sound.set', 'room_sound.add'] as const;

function cliLeaves(command: Command, path: string[] = []): { path: string; op: string | undefined }[] {
  if (command.commands.length === 0)
    return path.length === 0 ? [] : [{ path: path.join(' '), op: operationOf(command) }];
  return command.commands.flatMap((sub) => cliLeaves(sub, [...path, sub.name()]));
}

describe('room sound operations on every surface (D79, D27)', () => {
  it('are one command, one route and one MCP tool each, with nothing excluded', async () => {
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
      expect([...routes].sort()).toEqual([...OPS].sort());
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
      expect(JSON.stringify(EXCLUSIONS)).not.toContain(name);
    }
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
    expect(JSON.parse(shown.out).clips).toHaveLength(6);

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
    const samples = new Int16Array(16000 * 3);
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
