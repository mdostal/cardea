import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { afterEach, describe, expect, it } from 'vitest';
import { defaultCharacterDir } from '../../src/character/default.js';
import { bindControls, FACE_CONTROLS } from '../../src/character/live-face/controls.js';
import { createFaceDriver, createFrameBudget } from '../../src/character/live-face/driver.js';
import {
  LIVE_FACE_BUDGET_MS,
  LIVE_FACE_TEST_MODEL_ENV,
  type LiveFaceKit,
  liveFaceKitScript,
  loadLiveFace,
} from '../../src/character/live-face/index.js';
import { LIVE_FACE_MAX_VERTICES, readFaceModel } from '../../src/character/live-face/model.js';
import { faceFrame, faceModelPayload } from '../../src/character/live-face/payload.js';
import { importCharacterFromFolder, readInstalledCharacter } from '../../src/character/store.js';
import { resolveHome } from '../../src/home/resolve.js';
import { FACE_MODEL_MORPHS, faceModelBytes } from '../support/face-model.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const tempDir = (prefix: string) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
};

function read(bytes: Uint8Array) {
  const result = readFaceModel(bytes);
  if (!result.ok) throw new Error(result.reason);
  return result.model;
}

describe('live face model reader (PANT-3170)', () => {
  it('reads a GLB head with its named morphs, baking node transforms into positions', () => {
    const plain = read(faceModelBytes());
    const moved = read(faceModelBytes({ translation: [0.5, 0, 0] }));
    expect(plain.primitives).toHaveLength(1);
    expect(plain.morphs.map((m) => m.name)).toEqual(FACE_MODEL_MORPHS);
    expect(plain.morphs.every((m) => m.indices.length > 0 && m.deltas.length === m.indices.length * 3)).toBe(true);
    expect(moved.bounds.min[0] - plain.bounds.min[0]).toBeCloseTo(0.5, 5);
    // No NORMAL attribute in the file, so normals are computed: unit length (a vertex on the equator).
    const n = plain.primitives[0]?.normals.subarray((8 * 25 + 3) * 3) ?? new Float32Array();
    expect(Math.hypot(n[0] ?? 0, n[1] ?? 0, n[2] ?? 0)).toBeCloseTo(1, 4);
    expect(plain.testModel).toBeUndefined();
  });

  it('reads sparse morph targets the same as dense ones', () => {
    const dense = read(faceModelBytes());
    const sparse = read(faceModelBytes({ sparse: true }));
    expect(sparse.morphs.map((m) => [...m.indices])).toEqual(dense.morphs.map((m) => [...m.indices]));
    expect(sparse.morphs.map((m) => [...m.deltas])).toEqual(dense.morphs.map((m) => [...m.deltas]));
  });

  it('reads glTF JSON with a data-URI buffer, and refuses a buffer outside the file', () => {
    expect(read(faceModelBytes({ json: 'data-uri' })).morphs).toHaveLength(FACE_MODEL_MORPHS.length);
    expect(readFaceModel(faceModelBytes({ json: 'external' }))).toEqual({
      ok: false,
      reason: 'the model refers to a buffer outside the file',
    });
  });

  it('refuses junk, truncated files and models over the vertex limit, in words', () => {
    expect(readFaceModel(new TextEncoder().encode('not a model')).ok).toBe(false);
    const bytes = faceModelBytes();
    expect(readFaceModel(bytes.subarray(0, bytes.length - 64)).ok).toBe(false);
    const rings = 600;
    const huge = readFaceModel(faceModelBytes({ rings, segments: 600, morphs: [] }));
    expect((rings + 1) * 601).toBeGreaterThan(LIVE_FACE_MAX_VERTICES);
    expect(huge).toEqual({ ok: false, reason: `more than ${LIVE_FACE_MAX_VERTICES} vertices` });
  });

  it('reads VRM 1.0 and 0.x expression presets and the head bone; VRM 0.x is turned to face +Z', () => {
    const vrm1 = read(faceModelBytes({ vrm: 1 }));
    expect(vrm1.expressions.aa).toEqual([{ morph: 0, weight: 1 }]);
    expect(vrm1.expressions.blink).toEqual([
      { morph: 1, weight: 1 },
      { morph: 2, weight: 1 },
    ]);
    expect(vrm1.head).toEqual([0, 0.25, 0]);
    const vrm0 = read(faceModelBytes({ vrm: 0 }));
    expect(vrm0.expressions.aa).toEqual([{ morph: 0, weight: 1 }]);
    expect(vrm0.expressions.happy).toEqual([{ morph: 3, weight: 0.5 }]);
    // The jaw moves forward (+Z) in the file; flipped, it moves toward -Z... and the face now looks at +Z.
    const jaw = vrm0.morphs[0]?.deltas ?? new Float32Array();
    expect(jaw[2]).toBeLessThan(0);
  });

  it('carries the test-model marking from asset.extras', () => {
    expect(read(faceModelBytes({ testModel: 'Test model: a sphere' })).testModel).toBe('Test model: a sphere');
  });
});

describe('live face controls and payload (PANT-3170)', () => {
  it('binds the controls to OpenXR morph names', () => {
    const controls = bindControls(read(faceModelBytes()));
    expect(controls.jawOpen).toEqual([{ morph: 0, weight: 1 }]);
    expect(controls.blink?.map((b) => b.morph).sort()).toEqual([1, 2]);
    expect(controls.smile?.map((b) => b.morph).sort()).toEqual([3, 4]);
    expect(controls.browUp?.length).toBeGreaterThan(0);
    expect(controls.mouthRound?.length).toBeGreaterThan(0);
  });

  it('binds ARKit names and prefixed names by suffix', () => {
    const model = read(faceModelBytes({ morphs: ['blendShape1.jawOpen', 'eyeBlinkLeft', 'Fcl_MTH_mouthSmileLeft'] }));
    const controls = bindControls(model);
    expect(controls.jawOpen).toEqual([{ morph: 0, weight: 1 }]);
    expect(controls.blink?.[0]?.morph).toBe(1);
  });

  it('prefers VRM presets over morph names', () => {
    const controls = bindControls(read(faceModelBytes({ vrm: 1 })));
    expect(controls.jawOpen).toEqual([{ morph: 0, weight: 1 }]);
    expect(controls.smile).toEqual([{ morph: 3, weight: 0.8 }]);
  });

  it('leaves out controls the model cannot make', () => {
    const controls = bindControls(read(faceModelBytes({ morphs: ['jaw_drop'] })));
    expect(Object.keys(controls)).toEqual(['jawOpen']);
    expect(FACE_CONTROLS).toContain('jawOpen');
  });

  it('frames a head-only model whole and a VRM at its head bone', () => {
    const head = faceFrame(read(faceModelBytes()));
    expect(head.center[1]).toBeCloseTo(0.25, 3);
    expect(head.radius).toBeGreaterThan(0.1);
    const vrm = faceFrame(read(faceModelBytes({ vrm: 1 })));
    expect(vrm.center[1]).toBeGreaterThan(0.25);
  });

  it('builds a page payload with only the morphs the controls use, and the notice', () => {
    const model = read(faceModelBytes({ morphs: [...FACE_MODEL_MORPHS, 'tongue_out'], testModel: 'Test model' }));
    const payload = faceModelPayload(model);
    expect(payload.notice).toBe('Test model');
    expect(payload.morphs).toHaveLength(FACE_MODEL_MORPHS.length);
    expect(payload.primitives[0]?.positions).toMatch(/^[A-Za-z0-9+/]+=*$/);
    expect(faceModelPayload(model, 'Override').notice).toBe('Override');
    expect(faceModelPayload(read(faceModelBytes())).notice).toBeUndefined();
  });
});

describe('loadLiveFace (PANT-3170)', () => {
  function installWithModel(model?: Uint8Array) {
    const dir = tempDir('cardea-live-face-');
    mkdirSync(join(dir, 'receptionists'), { recursive: true });
    const home = resolveHome({ env: { CARDEA_HOME: dir } });
    const source = join(dir, 'source');
    cpSync(defaultCharacterDir(), source, { recursive: true });
    if (model) {
      writeFileSync(join(source, 'head.glb'), model);
      const yaml = readFileSync(join(source, 'character.yaml'), 'utf8');
      writeFileSync(join(source, 'character.yaml'), `${yaml}models:\n  - format: glb\n    path: head.glb\n`);
    }
    const imported = importCharacterFromFolder(home, 'studio', source, { adapter: 'character.local', source: 'test' });
    expect(imported.ok).toBe(true);
    return { home, dir };
  }

  it("draws the character's own model, without a notice", () => {
    const { home } = installWithModel(faceModelBytes());
    const load = loadLiveFace(home, 'studio', {});
    expect(load.ok).toBe(true);
    if (!load.ok) return;
    expect(load.source).toBe('head.glb');
    expect(load.payload.notice).toBeUndefined();
    expect(load.payload.controls.aa).toBeDefined();
    expect(load.payload.controls.jawOpen).toBeUndefined();
  });

  it('names a stand-in model on the camera even when it is the character model', () => {
    const { home } = installWithModel(faceModelBytes({ testModel: 'Test model: a sphere' }));
    const load = loadLiveFace(home, 'studio', {});
    expect(load.ok && load.payload.notice).toBe('Test model: a sphere');
  });

  it('falls back to the test model from the environment, always with a notice', () => {
    const { home, dir } = installWithModel();
    expect(loadLiveFace(home, 'studio', {})).toEqual({ ok: false, reason: 'the face has no 3D model' });
    const test = join(dir, 'test.glb');
    writeFileSync(test, faceModelBytes());
    const load = loadLiveFace(home, 'studio', { [LIVE_FACE_TEST_MODEL_ENV]: test });
    expect(load.ok && load.payload.notice).toBe('Test model, not the character');
    expect(load.ok && load.source).toBe(LIVE_FACE_TEST_MODEL_ENV);
    expect(loadLiveFace(home, 'studio', { [LIVE_FACE_TEST_MODEL_ENV]: join(dir, 'missing.glb') })).toEqual({
      ok: false,
      reason: `${LIVE_FACE_TEST_MODEL_ENV} cannot be read`,
    });
  });

  it('says why a model cannot be drawn', () => {
    const { home, dir } = installWithModel();
    const test = join(dir, 'external.gltf');
    writeFileSync(test, faceModelBytes({ json: 'external' }));
    expect(loadLiveFace(home, 'studio', { [LIVE_FACE_TEST_MODEL_ENV]: test })).toEqual({
      ok: false,
      reason: 'the test model cannot be drawn: the model refers to a buffer outside the file',
    });
  });

  it('never reads a model that links outside the character folder', () => {
    const { home, dir } = installWithModel(faceModelBytes());
    const outside = join(dir, 'outside.glb');
    writeFileSync(outside, faceModelBytes({ color: [1, 0, 0, 1] }));
    const installed = join(readInstalledCharacter(home, 'studio')?.dir ?? '', 'head.glb');
    rmSync(installed);
    symlinkSync(outside, installed);
    const load = loadLiveFace(home, 'studio', {});
    expect(load.ok).toBe(false);
  });
});

describe('face driver (PANT-3170)', () => {
  it('eases into the state expression instead of jumping', () => {
    const driver = createFaceDriver();
    driver.update(0);
    driver.setState('pleased');
    const early = driver.update(50).weights.smile ?? 0;
    const later = driver.update(1000).weights.smile ?? 0;
    expect(early).toBeGreaterThan(0.03);
    expect(early).toBeLessThan(later);
    expect(later).toBeGreaterThan(0.8);
    driver.setState('not-a-state');
    expect(driver.state).toBe('pleased');
  });

  it('opens the mouth with the voice and closes it in silence', () => {
    const driver = createFaceDriver();
    driver.update(0);
    expect(driver.update(100).weights.jawOpen).toBe(0);
    driver.setLoudness(0.6);
    const open = driver.update(300).weights.jawOpen ?? 0;
    expect(open).toBeGreaterThan(0.5);
    driver.setLoudness(0);
    expect(driver.update(900).weights.jawOpen ?? 1).toBeLessThan(0.01);
    driver.setLoudness(Number.NaN);
    expect(driver.update(1000).weights.jawOpen ?? 1).toBeLessThan(0.01);
  });

  it('blinks on its own every few seconds, the same way for the same seed', () => {
    const blinks = (seed: number) => {
      const driver = createFaceDriver(seed);
      const at: number[] = [];
      let was = 0;
      for (let t = 0; t <= 12_000; t += 20) {
        const b = driver.update(t).weights.blink ?? 0;
        if (b > 0.5 && was <= 0.5) at.push(t);
        was = b;
      }
      return at;
    };
    const first = blinks(7);
    expect(first.length).toBeGreaterThanOrEqual(2);
    expect(first.length).toBeLessThanOrEqual(5);
    expect(blinks(7)).toEqual(first);
  });

  it('turns the head toward the state pose', () => {
    const driver = createFaceDriver();
    driver.setState('thinking');
    let pose = driver.update(0);
    for (let t = 100; t <= 3000; t += 100) pose = driver.update(t);
    expect(pose.yaw).toBeLessThan(-3);
    expect(pose.roll).toBeGreaterThan(2);
  });
});

describe('frame budget (PANT-3170)', () => {
  const budget = () => createFrameBudget({ budgetMs: LIVE_FACE_BUDGET_MS, cooldownMs: 5000, maxFallbacks: 3 });

  it('stays live while frames fit in the 15 fps budget', () => {
    const b = budget();
    expect(LIVE_FACE_BUDGET_MS).toBe(67);
    for (let t = 0; t < 2000; t += 67) {
      b.tick(t);
      expect(b.live(t)).toBe(true);
      b.record(t, 10);
    }
    expect(b.stats()).toMatchObject({ misses: 0, fallbacks: 0, onStills: false, p50: 10 });
  });

  it('puts the camera on stills for the cooldown after a slow frame, then goes live again', () => {
    const b = budget();
    b.tick(0);
    b.record(0, 80);
    expect(b.live(100)).toBe(false);
    b.tick(100);
    expect(b.stats()).toMatchObject({ misses: 1, fallbacks: 1, onStills: true, strikes: 1 });
    expect(b.live(4999)).toBe(false);
    expect(b.live(5000)).toBe(true);
  });

  it('lets one late frame pass, such as while the next reply is decoded', () => {
    const b = budget();
    b.tick(0);
    b.tick(400);
    b.record(400, 5);
    for (const t of [467, 534, 601]) {
      b.tick(t);
      b.record(t, 5);
    }
    expect(b.live(700)).toBe(true);
    expect(b.stats().misses).toBe(0);
  });

  it('counts a page starved for a while (frames far apart) as a miss', () => {
    const b = budget();
    let t = 0;
    b.tick(t);
    for (const gap of [67, 300, 67, 300, 300, 67, 300]) {
      t += gap;
      expect(b.live(t)).toBe(true);
      b.tick(t);
      b.record(t, 5);
    }
    expect(b.live(t + 1)).toBe(false);
    expect(b.stats()).toMatchObject({ misses: 1, fallbacks: 1, onStills: true });
  });

  /** Runs the camera from `from` to `to` at 15 frames a second and gives the times the face came or went. */
  const run = (b: ReturnType<typeof budget>, from: number, to: number, drawMs: (t: number) => number, gap = 67) => {
    const changes: { at: number; shown: boolean }[] = [];
    let shown = !b.trying();
    for (let t = from; t < to; t += gap) {
      b.tick(t);
      if (b.live(t)) b.record(t, drawMs(t));
      if (shown === b.trying()) {
        shown = !shown;
        changes.push({ at: t, shown });
      }
    }
    return changes;
  };

  it('tries the face out of sight before it is shown again', () => {
    const b = budget();
    // Slow once, and slow again when it is tried after the rest: the camera shows no face in between.
    const changes = run(b, 0, 20_000, (t) => (t === 0 || (t >= 5000 && t < 5100) ? 200 : 10));
    expect(changes.map((c) => c.shown)).toEqual([false, true]);
    expect(changes[1]?.at).toBeGreaterThan(10_000 + 14 * 67);
    expect(b.stats()).toMatchObject({ fallbacks: 2, onStills: false });
  });

  it('comes back after three slow moments, and a good stretch takes them back', () => {
    const b = budget();
    const busy = (t: number) => (t < 12_000 ? 200 : 10);
    const changes = run(b, 0, 80_000, busy);
    // Three falls make the rest a minute long; then the computer is free again and the face returns for good.
    expect(changes.map((c) => c.shown)).toEqual([false, true]);
    expect(b.stats()).toMatchObject({ fallbacks: 3, strikes: 3, onStills: false, max: 200 });
    run(b, 80_000, 80_000 + 190_000, () => 10);
    expect(b.stats()).toMatchObject({ fallbacks: 3, strikes: 0 });
    // A slow moment much later is a first one again: a short rest.
    b.record(300_000, 200);
    expect(b.live(304_900)).toBe(false);
    expect(b.live(305_000)).toBe(true);
  });

  it('asks a computer that cannot do it ever more seldom, and never shows the face there', () => {
    const b = budget();
    const changes = run(b, 0, 3_600_000, () => 200);
    expect(changes.map((c) => c.shown)).toEqual([false]);
    expect(b.stats().fallbacks).toBeLessThan(14);
  });

  it('waits with the trial while the page does not keep time', () => {
    const b = budget();
    b.record(0, 200);
    for (let t = 0; t <= 9000; t += 300) b.tick(t);
    expect(b.live(9000)).toBe(false);
    for (let t = 9067; t <= 9500; t += 67) b.tick(t);
    expect(b.live(9500)).toBe(true);
  });
});

describe('live face kit script (PANT-3170)', () => {
  function kitIn(origin: string, top = true) {
    const window: Record<string, unknown> = {};
    window.top = top ? window : {};
    runInNewContext(liveFaceKitScript(), { window, location: { origin }, atob, Math });
    return window.cardeaLiveFaceKit as LiveFaceKit | undefined;
  }

  it('is self-contained: its functions run with nothing from the module around them', () => {
    const kit = kitIn('https://meet.google.com');
    expect(kit).toBeDefined();
    if (!kit) return;
    const driver = kit.createFaceDriver(3);
    driver.setState('speaking');
    driver.setLoudness(0.5);
    driver.update(0);
    expect(driver.update(200).weights.jawOpen).toBeGreaterThan(0.3);
    const b = kit.createFrameBudget({ budgetMs: 67, cooldownMs: 5000, maxFallbacks: 3 });
    b.record(0, 100);
    expect(b.stats().fallbacks).toBe(1);
    const payload = faceModelPayload(read(faceModelBytes()));
    const noGl = { createElement: () => ({ width: 0, height: 0, getContext: () => null }) };
    expect(kit.createFaceRenderer(noGl as never, payload, 640, 360)).toBeUndefined();
  });

  it('installs only on the top Meet page', () => {
    expect(kitIn('https://example.com')).toBeUndefined();
    expect(kitIn('https://meet.google.com', false)).toBeUndefined();
  });
});
