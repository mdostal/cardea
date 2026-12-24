// The character's own 3D model, drawn live (PANT-3421). This module and three.js with it are loaded only
// when a character has a model (face/CharacterFace.tsx imports it lazily), as a chunk of their own, so the
// first page load does not grow.
//
// The model is untrusted data: it arrives as one self-contained GLB from the listener's model route, is
// parsed from memory, and the loader is told to fetch nothing: any address in the file other than the
// loader's own in-memory blob is turned into an empty one. glTF carries no scripts.
//
// face/motion.ts decides what moves; this only copies its numbers onto the model's expressions and bones,
// frames the head and upper body, and gives up (onFailed) when WebGL is missing or the page draws fewer than
// 24 frames a second for two measurements in a row (one slow one can be a pause).
import { type VRM, VRMLoaderPlugin, VRMUtils } from '@pixiv/three-vrm';
import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { createFaceMotion, FACE_EXPRESSIONS, speechLevel } from './motion';

export type LiveFaceFailure = 'webgl' | 'slow' | 'model';

export interface LiveFaceProps {
  model: ArrayBuffer;
  state: string;
  /** The loudness of the character's audio playing on this page now; without it the mouth moves while speaking. */
  level?: () => number;
  reducedMotion: boolean;
  label: string;
  onFailed(why: LiveFaceFailure): void;
}

/** The slowest the face may draw before the picture takes its place. */
export const MIN_FPS = 24;
const FPS_WINDOW_MS = 2000;
const SLOW_WINDOWS = 2;
const WARMUP_MS = 600;
const DEG = Math.PI / 180;
const FOV = 24;

/** Parses the model from memory; every address the loader would fetch, except its own blobs, is emptied. */
async function loadModel(bytes: ArrayBuffer): Promise<VRM> {
  const manager = new THREE.LoadingManager();
  manager.setURLModifier((url) => (url.startsWith('blob:') ? url : 'data:,'));
  const loader = new GLTFLoader(manager);
  loader.register((parser) => new VRMLoaderPlugin(parser));
  const gltf = await loader.parseAsync(bytes, '');
  const vrm = gltf.userData.vrm as VRM | undefined;
  if (!vrm) throw new Error('not a VRM');
  VRMUtils.removeUnnecessaryVertices(gltf.scene);
  VRMUtils.rotateVRM0(vrm);
  return vrm;
}

/** Points the camera at the head and the upper body, wide enough for a narrow panel. */
function frame(vrm: VRM, camera: THREE.PerspectiveCamera) {
  vrm.scene.updateMatrixWorld(true);
  const at = (bone: 'head' | 'hips' | 'neck') =>
    vrm.humanoid.getRawBoneNode(bone)?.getWorldPosition(new THREE.Vector3());
  const box = new THREE.Box3().setFromObject(vrm.scene);
  const head = at('head') ?? new THREE.Vector3(0, box.max.y - 0.1, 0);
  const hips = at('hips');
  const unit = Math.max(hips ? head.y - hips.y : (box.max.y - box.min.y) * 0.4, 0.2);
  // The top of the head (hair included) with a little room, and down to the middle of the chest.
  const top = Math.min(box.max.y, head.y + unit * 0.7) + unit * 0.06;
  const bottom = head.y - unit * 0.85;
  const centre = new THREE.Vector3(head.x, (top + bottom) / 2, head.z);
  const half = (top - bottom) / 2;
  const tan = Math.tan((FOV / 2) * DEG);
  const tall = half / tan;
  const wide = (half * 0.8) / tan / Math.max(camera.aspect, 0.1);
  const distance = Math.max(tall, wide);
  camera.position.set(centre.x, centre.y + unit * 0.02, centre.z + distance);
  camera.lookAt(centre);
  camera.near = Math.max(distance / 50, 0.01);
  camera.far = distance * 10;
  camera.updateProjectionMatrix();
}

export default function LiveFace({ model, state, level, reducedMotion, label, onFailed }: LiveFaceProps) {
  const host = useRef<HTMLDivElement>(null);
  const live = useRef({ state, level, onFailed });
  live.current = { state, level, onFailed };

  useEffect(() => {
    const container = host.current;
    if (!container) return;
    let renderer: THREE.WebGLRenderer;
    try {
      // three.js throws when the browser has no WebGL 2.
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' });
    } catch {
      live.current.onFailed('webgl');
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.domElement.setAttribute('aria-hidden', 'true');
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.add(new THREE.HemisphereLight(0xffffff, 0x8a8a8a, 1.6));
    const key = new THREE.DirectionalLight(0xffffff, 1.4);
    key.position.set(0.6, 1.2, 2);
    scene.add(key);
    const camera = new THREE.PerspectiveCamera(FOV, 1, 0.01, 100);
    const gaze = new THREE.Object3D();
    scene.add(gaze);
    const motion = createFaceMotion({ seed: 1, reducedMotion });

    let vrm: VRM | undefined;
    let raf = 0;
    let stopped = false;
    let last = performance.now();
    let windowStart = -1;
    let frames = 0;
    let slowWindows = 0;

    const size = () => {
      // A resize redraws at a new size, so the frame rate is measured afresh.
      windowStart = -1;
      const width = Math.max(container.clientWidth, 1);
      const height = Math.max(container.clientHeight, 1);
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      if (vrm) frame(vrm, camera);
      else camera.updateProjectionMatrix();
    };
    const resize = new ResizeObserver(size);
    resize.observe(container);
    // A hidden page draws nothing, so its frame rate says nothing about the machine.
    const onVisibility = () => {
      windowStart = -1;
    };
    document.addEventListener('visibilitychange', onVisibility);

    const tick = (now: number) => {
      if (stopped || !vrm) return;
      raf = requestAnimationFrame(tick);
      const dt = Math.min((now - last) / 1000, 0.1);
      last = now;
      const { state: current, level: levelOf } = live.current;
      motion.setState(current);
      motion.setLevel(levelOf ? levelOf() : current === 'speaking' ? speechLevel(now) : 0);
      const f = motion.update(now);

      const expressions = vrm.expressionManager;
      if (expressions) for (const name of FACE_EXPRESSIONS) expressions.setValue(name, f.expressions[name]);
      const bone = (name: Parameters<VRM['humanoid']['getNormalizedBoneNode']>[0]) =>
        vrm?.humanoid.getNormalizedBoneNode(name);
      const neck = bone('neck');
      const head = bone('head');
      const split = neck ? 0.4 : 0;
      neck?.rotation.set(f.head.pitch * split * DEG, f.head.yaw * split * DEG, f.head.roll * split * DEG, 'YXZ');
      head?.rotation.set(
        f.head.pitch * (1 - split) * DEG,
        f.head.yaw * (1 - split) * DEG,
        f.head.roll * (1 - split) * DEG,
        'YXZ',
      );
      const chest = bone('upperChest') ?? bone('chest') ?? bone('spine');
      chest?.rotation.set(-f.breath * DEG, 0, 0);
      bone('leftUpperArm')?.rotation.set(0, 0, -f.arms.down * DEG);
      bone('rightUpperArm')?.rotation.set(0, 0, f.arms.down * DEG);
      bone('leftLowerArm')?.rotation.set(0, -f.arms.elbow * DEG, 0);
      bone('rightLowerArm')?.rotation.set(0, f.arms.elbow * DEG, 0);

      // The eyes rest on the person in front of the screen, with the motion's small glances.
      const distance = camera.position.length() || 1;
      gaze.position.set(
        camera.position.x + Math.tan(f.gaze.yaw * DEG) * distance,
        camera.position.y + Math.tan(f.gaze.pitch * DEG) * distance,
        camera.position.z,
      );
      vrm.update(dt);
      renderer.render(scene, camera);

      if (document.visibilityState === 'hidden') return;
      if (windowStart < 0) {
        windowStart = now + WARMUP_MS;
        frames = 0;
      } else if (now >= windowStart) {
        frames += 1;
        if (now - windowStart >= FPS_WINDOW_MS) {
          const fps = (frames * 1000) / (now - windowStart);
          windowStart = now;
          frames = 0;
          // One slow window can be a pause (a screenshot, a busy moment); two in a row is the device.
          slowWindows = fps < MIN_FPS ? slowWindows + 1 : 0;
          if (slowWindows >= SLOW_WINDOWS) {
            stopped = true;
            live.current.onFailed('slow');
          }
        }
      }
    };

    loadModel(model).then(
      (loaded) => {
        if (stopped) {
          VRMUtils.deepDispose(loaded.scene);
          return;
        }
        vrm = loaded;
        if (vrm.lookAt) vrm.lookAt.target = gaze;
        scene.add(vrm.scene);
        size();
        last = performance.now();
        raf = requestAnimationFrame(tick);
        container.dataset.ready = 'true';
      },
      () => {
        if (!stopped) live.current.onFailed('model');
      },
    );

    return () => {
      stopped = true;
      cancelAnimationFrame(raf);
      resize.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      if (vrm) VRMUtils.deepDispose(vrm.scene);
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
    };
  }, [model, reducedMotion]);

  return <div ref={host} className="live-face-canvas" role="img" aria-label={label} />;
}
