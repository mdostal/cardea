// PANT-4773: a face drawn live from one accepted picture. The folder beside `character.yaml`, what is refused
// and why, which face it counts as, and how the shared driver moves it. The face is a drawn one.
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadMeetCamera } from '../../src/adapters/channel/meet-browser/camera.js';
import { faceOptions } from '../../src/assistants/face.js';
import { defaultCharacterDir } from '../../src/character/default.js';
import { createFaceDriver, type FacePose } from '../../src/character/live-face/driver.js';
import { createPictureMoves } from '../../src/character/live-face/picture-moves.js';
import { PICTURE_FACE_MAX_BYTES, readPictureFace } from '../../src/character/live-face/picture-payload.js';
import { importCharacterFromFolder } from '../../src/character/store.js';
import type { HomePath } from '../../src/home/resolve.js';
import { type DrawnFace, drawnFace, writeDrawnFace } from '../support/picture-face.js';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-picture-face-'));
  dirs.push(dir);
  return dir;
}
function character(change?: (face: DrawnFace) => void): string {
  const dir = temp();
  cpSync(defaultCharacterDir(), dir, { recursive: true });
  writeDrawnFace(dir, change);
  return dir;
}
const reason = (dir: string) => {
  const read = readPictureFace(dir);
  return read.ok ? 'drawn' : read.reason;
};

describe('PANT-4773 the picture face folder', () => {
  it('reads the settings, the mesh and the pictures', () => {
    const read = readPictureFace(character());
    if (!read.ok) throw new Error(read.reason);
    expect(read.payload.kind).toBe('picture');
    expect(Object.keys(read.payload.textures)).toEqual(['sheet', 'head']);
    expect(read.payload.textures.head?.image).toMatch(/^data:image\/png;base64,/);
    expect(read.files.sort()).toEqual(
      ['face.json', 'head.png', 'mesh.bin', 'sheet.png'].map((f) => `picture-face/${f}`),
    );
  });

  it('says in plain words why a folder is refused', () => {
    const of = (change: (face: DrawnFace) => void) => reason(character(change));
    expect(of((f) => f.files.delete('head.png'))).toBe('picture-face/head.png is missing');
    expect(of((f) => f.files.delete('mesh.bin'))).toBe('picture-face/mesh.bin is missing');
    expect(of((f) => Object.assign(f.settings, { version: 2 }))).toBe(
      'it is made for version 2, and this Cardea draws version 1',
    );
    expect(of((f) => Object.assign(f.settings.textures.head ?? {}, { file: '../idle.png' }))).toContain(
      'points outside the picture face',
    );
    expect(of((f) => Object.assign(f.settings.textures.head ?? {}, { file: '/etc/hostname' }))).toContain(
      'points outside the picture face',
    );
    expect(of((f) => Object.assign(f.settings.textures.head ?? {}, { width: 64 }))).toBe(
      'head.png is 128x128 and should be 64x128',
    );
    expect(of((f) => Object.assign(f.settings.textures.head ?? {}, { width: 8192 }))).toContain(
      'face.json is not right',
    );
    expect(of((f) => f.files.set('head.png', Buffer.from('<svg onload="x()"/>')))).toBe(
      'head.png is not a WebP or PNG picture',
    );
    expect(of((f) => f.files.set('mesh.bin', Buffer.alloc(100)))).toContain('it was not copied whole');
    expect(of((f) => Object.assign(f.settings.mesh.parts.hair ?? {}, { vertices: 3 }))).toBe(
      'hair names a point it does not have',
    );
    expect(of((f) => Object.assign(f.settings.mesh.parts.hair ?? {}, { vertices: 60_000 }))).toContain('does not fit');
    expect(of((f) => Object.assign(f.settings.tiles.eyes ?? {}, { texture: 'nowhere' }))).toContain('nowhere');
    expect(of((f) => Object.assign(f.settings.tiles.eyes ?? {}, { at: [240, 0, 32, 32] }))).toBe(
      'eyes lies outside its picture',
    );
    expect(of((f) => Object.assign(f.settings, { script: 'alert(1)' }))).toContain('face.json is not right');
    const broken = character();
    writeFileSync(join(broken, 'picture-face', 'face.json'), '{');
    expect(reason(broken)).toContain('not readable JSON');
  });

  it('refuses values that are no numbers, and pictures that unpack too large', () => {
    const of = (change: (face: DrawnFace) => void) => reason(character(change));
    const put = (at: (face: DrawnFace) => number, value: number) => (f: DrawnFace) =>
      void f.files.get('mesh.bin')?.writeFloatLE(value, at(f));
    const seam = (f: DrawnFace) => (f.settings.mesh as unknown as { seam: { at: number } }).seam.at;
    expect(of(put((f) => (f.settings.mesh.parts.hair?.at ?? 0) + 4, Number.NaN))).toBe(
      'hair has a value in mesh.bin that is not a number',
    );
    expect(of(put((f) => (f.settings.mesh.parts.body?.at ?? 0) + 8, Number.POSITIVE_INFINITY))).toBe(
      'body has a value in mesh.bin that is not a number',
    );
    expect(of(put((f) => seam(f) + 40, Number.NaN))).toBe(
      'the line of the lips has a value in mesh.bin that is not a number',
    );
    expect(of(put((f) => f.settings.mesh.parts.upper?.at ?? 0, 1e30))).toContain('far outside the picture');

    // A PNG says its size in its first bytes; a few bytes can claim the largest picture.
    const large = (f: DrawnFace) => {
      for (const name of ['sheet', 'head']) {
        const png = f.files.get(`${name}.png`);
        png?.writeUInt32BE(4096, 16);
        png?.writeUInt32BE(name === 'sheet' ? 2048 : 4096, 20);
        Object.assign(f.settings.textures[name] ?? {}, { width: 4096, height: name === 'sheet' ? 2048 : 4096 });
      }
    };
    expect(of(large)).toBe(
      'its pictures are too large together: at most 16 million points, and head.png goes over that',
    );
  });

  it('refuses links and too much', () => {
    const linked = character();
    const head = join(linked, 'picture-face', 'head.png');
    const outside = join(temp(), 'outside.png');
    renameSync(head, outside);
    symlinkSync(outside, head);
    expect(reason(linked)).toBe('picture-face/head.png is a link to another file; it must be the file itself');

    const folder = character();
    const away = join(temp(), 'away');
    renameSync(join(folder, 'picture-face'), away);
    symlinkSync(away, join(folder, 'picture-face'));
    expect(reason(folder)).toContain('reached through a link');

    const large = character();
    truncateSync(join(large, 'picture-face', 'head.png'), PICTURE_FACE_MAX_BYTES);
    expect(reason(large)).toContain('head.png is too large');
  });
});

describe('PANT-4773 a character with a picture face', () => {
  const SLUG = 'front-desk';
  const install = (folder: string) => {
    const home = temp() as HomePath;
    mkdirSync(join(home, 'receptionists', SLUG), { recursive: true });
    return {
      home,
      result: importCharacterFromFolder(home, SLUG, folder, { adapter: 'character.local', source: 'test' }),
    };
  };

  it('is imported with its files and nothing else, and counts as the 2D face', () => {
    const folder = character();
    writeFileSync(join(folder, 'picture-face', 'notes.txt'), 'not part of it');
    const { home, result } = install(folder);
    if (!result.ok) throw new Error(JSON.stringify(result.errors));
    expect(readdirSync(join(result.character.dir, 'picture-face')).sort()).toEqual([
      'face.json',
      'head.png',
      'mesh.bin',
      'sheet.png',
    ]);
    expect(faceOptions(result.character).map((o) => o.available)).toEqual([true, true, false]);

    const said: string[] = [];
    const instead: string[] = [];
    const kind = (face: 'picture' | '2d' | '3d') => {
      const camera = loadMeetCamera(
        home,
        SLUG,
        face,
        (why, now) => {
          said.push(why);
          instead.push(now);
        },
        {},
      );
      // Its still pictures stand in the live face's own frame, whichever face is asked for.
      expect(camera?.framed).toBe(true);
      const live = camera?.liveFace;
      return live && 'kind' in live ? live.kind : live;
    };
    expect(kind('picture')).toBeUndefined();
    expect(kind('2d')).toBe('picture');
    expect(said).toEqual([]);
    // Without a 3D model, a wish for 3D is met with the picture face.
    expect(kind('3d')).toBe('picture');
    expect(said).toEqual(['the face has no 3D model']);
    expect(instead).toEqual(['picture face']);
  });

  it('is refused at import when it is broken; one that breaks later leaves the still picture and says why', () => {
    const { result } = install(character((f) => f.files.delete('head.png')));
    expect(result).toEqual({
      ok: false,
      errors: [{ file: 'picture-face', message: 'picture-face/head.png is missing' }],
    });

    const { home, result: good } = install(character());
    if (!good.ok) throw new Error('not imported');
    rmSync(join(good.character.dir, 'picture-face', 'head.png'));
    const said: string[] = [];
    const camera = loadMeetCamera(home, SLUG, '2d', (why) => said.push(why), {});
    expect(camera?.states.idle).toBeDefined();
    expect(camera?.liveFace).toBeUndefined();
    expect(said).toEqual(['the picture face cannot be drawn: picture-face/head.png is missing']);
    expect(existsSync(good.character.dir)).toBe(true);
  });
});

describe('PANT-4773 how the driver moves a picture', () => {
  const limits = drawnFace().settings.moves;
  const pose = (weights: Record<string, number>, turn: Partial<FacePose> = {}): FacePose => ({
    weights,
    yaw: 0,
    pitch: 0,
    roll: 0,
    ...turn,
  });
  /** Holds one pose for a second and gives where it ends. */
  const held = (p: FacePose) => {
    const move = createPictureMoves(limits);
    let last = move(p, 0);
    for (let t = 33; t <= 1000; t += 33) last = move(p, t);
    return last;
  };

  it('rests in the neutral picture and smiles only as an action', () => {
    expect(held(pose({ browUp: 0.25 }))).toMatchObject({ neu: 1, rel: 1, smile: 0, ah: 0, oo: 0, ee: 0, brow: 0 });
    const smiling = held(pose({ smile: 0.85 }));
    expect(smiling.neu).toBe(0);
    expect(smiling.smile).toBeCloseTo(limits.smile);
    const driver = createFaceDriver();
    const move = createPictureMoves(limits);
    const course = Array.from({ length: 150 }, (_, i) => move(driver.update(i * 33), i * 33));
    expect(Math.max(...course.slice(0, 40).map((p) => p.smile))).toBeGreaterThan(0.2);
    expect(Math.max(...course.slice(60).map((p) => p.smile))).toBe(0);
  });

  it("keeps the head and eyes inside this portrait's measure, and turns them the driver's way", () => {
    const far = held(pose({ lookRight: 1, lookUp: 1 }, { yaw: 18, pitch: 15, roll: 15 }));
    expect(far.turn).toBeGreaterThan(limits.turn * 0.8);
    expect(far.turn).toBeLessThanOrEqual(limits.turn);
    // The driver's pitch goes up; the picture's nod goes down. Its right is the viewer's left.
    expect(far.nod).toBeLessThan(0);
    expect(far.nod).toBeGreaterThanOrEqual(-limits.nod);
    expect(far.roll).toBeLessThanOrEqual(limits.roll);
    expect(far.gx).toBe(-limits.gaze[0]);
    expect(far.gy).toBe(-limits.gaze[1]);
  });

  it('moves the head gently at 15 frames, however quickly the driver turns it', () => {
    // How far one degree carries the face on a picture 1280 points wide.
    const speed = (a: { turn: number; nod: number; roll: number }, b: typeof a) =>
      Math.hypot((a.turn - b.turn) * 4.4, (a.nod - b.nod) * 4.4, (a.roll - b.roll) * 3.4);
    const follow = (at: (i: number) => FacePose, gap: number) => {
      const move = createPictureMoves(limits);
      const course = Array.from({ length: 300 }, (_, i) => move(at(i), i * gap));
      return course.slice(1).map((p, i) => speed(p, course[i] ?? p));
    };
    const flung = follow((i) => pose({}, { yaw: i % 40 < 20 ? 18 : -18, pitch: i % 14 < 7 ? 15 : -15, roll: 15 }), 67);
    expect(Math.max(...flung)).toBeLessThanOrEqual(2.5);
    expect(Math.max(...flung)).toBeGreaterThan(1.5);
    // It gathers speed: no frame is much faster than the one before.
    expect(Math.max(...flung.slice(1).map((v, i) => Math.abs(v - (flung[i] ?? 0))))).toBeLessThan(1);
    // After a late frame it goes on from where it was: it does not jump to catch up.
    const late = follow((i) => pose({}, { yaw: i % 40 < 20 ? 18 : -18 }), 200);
    expect(Math.max(...late)).toBeLessThanOrEqual(2.5);
    const driver = createFaceDriver(3);
    driver.setState('speaking');
    const talking = follow((i) => driver.update(i * 67), 67);
    expect(Math.max(...talking)).toBeLessThanOrEqual(2.5);
    // It is no statue either.
    expect(talking.reduce((sum, v) => sum + v, 0) / talking.length).toBeGreaterThan(0.2);
  });

  it('begins where the still picture is', () => {
    const first = createPictureMoves(limits)(pose({ aa: 1, blink: 1 }, { yaw: 18, pitch: 9 }), 5000);
    expect(first).toMatchObject({ turn: 0, nod: 0, roll: 0, ah: 0, closed: 0, rel: 1, neu: 1 });
  });

  it('takes two frames to shut the eyes and three to open them, and leaves no slit', () => {
    for (const gap of [33, 67, 125]) {
      const driver = createFaceDriver(2);
      const move = createPictureMoves(limits);
      const lids = Array.from(
        { length: Math.ceil(30_000 / gap) },
        (_, i) => move(driver.update(i * gap), i * gap).closed,
      );
      const blinks = lids.flatMap((v, i) => (v === 1 && lids[i - 1] !== 1 ? [i] : []));
      expect(blinks.length).toBeGreaterThan(4);
      for (const i of blinks) {
        expect(lids[i - 1]).toBeGreaterThan(0);
        expect(lids[i - 1]).toBeLessThan(0.8);
        const opening = lids.slice(lids.indexOf(1, i), i + 12).filter((v) => v > 0 && v < 1);
        expect(opening.length).toBeGreaterThanOrEqual(2);
      }
      expect(lids.filter((v) => v > 0.8 && v < 1)).toEqual([]);
    }
  });

  it('shuts the lips on an m or b within two frames, and parts them for an s', () => {
    const move = createPictureMoves(limits);
    for (let t = 0; t < 600; t += 67) move(pose({ aa: 0.8 }), t);
    move(pose({ aa: 0.5, pressed: 1 }), 670);
    const shut = move(pose({ aa: 0.5, pressed: 1 }), 737);
    expect(shut.ah * 48).toBeLessThan(2);
    expect(shut.mm).toBeGreaterThan(0);
    const hiss = held(pose({ hiss: 1 }));
    expect(hiss.ee).toBeGreaterThan(0.2);
    expect(hiss.ah).toBeLessThan(0.05);
  });

  it('gives each sound its shape and closes again', () => {
    expect(held(pose({ aa: 1 })).ah).toBeCloseTo(limits.mouth[0], 1);
    const round = held(pose({ ou: 0.7 }));
    expect(round.oo).toBeGreaterThan(0.7);
    expect(round.ee + round.ah).toBeLessThan(0.05);
    // `ih` is the driver's name for the sound of "see".
    expect(held(pose({ ih: 1 })).ee).toBeCloseTo(limits.mouth[2], 1);
    const move = createPictureMoves(limits);
    for (let t = 0; t < 600; t += 33) move(pose({ aa: 1 }), t);
    let p = move(pose({}), 633);
    for (let t = 666; t < 900; t += 33) p = move(pose({}), t);
    expect(p.ah).toBeLessThan(0.05);
  });

  it('never lets the lips jump, also at the 15 frames of a meeting camera', () => {
    const move = createPictureMoves(limits);
    let before = move(pose({}), 0);
    for (let i = 1; i < 60; i++) {
      const now = move(pose(i % 4 < 2 ? { aa: 1 } : { ou: 1 }), i * 67);
      const reach = Math.abs(now.ah - before.ah) * 48 + Math.abs(now.oo - before.oo) * 34;
      expect(reach).toBeLessThanOrEqual((290 * 67) / 1000 + 0.01);
      before = now;
    }
  });

  it('lets the hair come after the head and settle', () => {
    const move = createPictureMoves(limits);
    move(pose({}), 0);
    const swing = Array.from({ length: 200 }, (_, i) => move(pose({}, { yaw: 12 }), (i + 1) * 33).sway);
    expect(Math.min(...swing)).toBeLessThan(-5);
    expect(Math.abs(swing.at(-1) ?? 99)).toBeLessThan(0.5);
    for (const s of swing) expect(Math.abs(s)).toBeLessThanOrEqual(limits.sway);
  });
});
