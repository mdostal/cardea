// Draws a character's own 3D model and moves it (PANT-3421): a VRM through its expressions, eyes, head, arms and
// hair, any other glTF model through its named face shapes. A model without mouth shapes opens its jaw bone
// with the voice, and one without a blink shuts its eyelid bones (PANT-3455). It holds three.js and three-vrm, so it is only
// loaded when a character has a model (`LiveFace.tsx` imports it on demand).
//
// The model is a file somebody else made: it is parsed as data and may load nothing. The listener's model
// route refuses one that names another file, and the loader below may open only `blob:` and `data:` addresses.
import { type VRM, VRMLoaderPlugin, VRMUtils } from '@pixiv/three-vrm';
import {
  AmbientLight,
  type Bone,
  Box3,
  DirectionalLight,
  Euler,
  LoadingManager,
  type Mesh,
  Object3D,
  PerspectiveCamera,
  Quaternion,
  Scene,
  type SkinnedMesh,
  TextureLoader,
  Vector3,
  WebGLRenderer,
} from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import {
  bindControls,
  type FaceControl,
  type FaceControls,
} from '../../../receptionist/src/character/live-face/controls';
import type { FacePose, FaceTurn } from '../../../receptionist/src/character/live-face/driver';
import { type RigPart, rigBones } from '../../../receptionist/src/character/live-face/rig';
import { mouthFor } from './face-motion';

export interface FaceScene {
  /** Moves the model to `pose` at `nowMs` and draws it. `still` leaves out breathing and swaying hair. */
  draw(pose: FacePose, nowMs: number, still: boolean): void;
  resize(width: number, height: number, ratio: number): void;
  dispose(): void;
}

const RAD = Math.PI / 180;
/** How far the eyes turn at a full look, in degrees. */
const EYE_TURN = 25;
/** How far the arms hang from the T pose, in radians. */
const ARMS_DOWN = 1.22;
/** A narrow lens, so the face is not stretched as it would be up close. */
const FIELD_OF_VIEW = 20;
/** How far a jaw bone opens at a full jawOpen, and an eyelid bone shuts at a full blink, in radians. */
const JAW_TURN = 18 * RAD;
const LID_TURN = 30 * RAD;

type Move = (pose: FacePose, seconds: number, delta: number, still: boolean) => void;

interface Rig {
  root: Object3D;
  move: Move;
  /** Where to look and how tall a picture to take, in metres. */
  frame: { centre: Vector3; height: number };
}

function loader(asVrm: boolean): GLTFLoader {
  const manager = new LoadingManager();
  manager.setURLModifier((url) => (/^(blob|data):/.test(url) ? url : 'data:,'));
  const gltf = new GLTFLoader(manager);
  gltf.register((parser) => {
    // The default picture loader fetches `blob:` addresses, which the app's content rules refuse; an <img> may.
    (parser as unknown as { textureLoader: TextureLoader }).textureLoader = new TextureLoader(manager);
    return { name: 'cardea-pictures-by-element' };
  });
  if (asVrm) gltf.register((parser) => new VRMLoaderPlugin(parser));
  return gltf;
}

/** Reads the model: as a VRM where it is a whole one, else as a plain glTF head. Exported for the tests. */
export async function rigOf(bytes: ArrayBuffer): Promise<Rig> {
  let vrm: VRM | undefined;
  try {
    vrm = (await loader(true).parseAsync(bytes, '')).userData.vrm as VRM | undefined;
  } catch {
    // A VRM of a head alone has no body bones, which the VRM reader insists on. Its face shapes still move.
  }
  if (vrm) return vrmRig(vrm);
  const { scene, parser } = await loader(false).parseAsync(bytes, '');
  const json = parser.json as {
    extensions?: {
      VRM?: { humanoid?: { humanBones?: { bone?: string; node?: number }[] } };
      VRMC_vrm?: { humanoid?: { humanBones?: Record<string, { node?: number }> } };
    };
  };
  // A VRM 0 faces away from the viewer.
  if (json.extensions?.VRM) scene.rotation.y = Math.PI;
  // A VRM head the VRM reader refused still names its jaw.
  const jawAt =
    json.extensions?.VRMC_vrm?.humanoid?.humanBones?.jaw?.node ??
    json.extensions?.VRM?.humanoid?.humanBones?.find((bone) => bone.bone === 'jaw')?.node;
  const jaw = jawAt === undefined ? undefined : ((await parser.getDependency('node', jawAt)) as Object3D);
  return morphRig(scene, jaw);
}

/** The first bone named for a jaw, and the upper eyelid bones, found by name. */
function namedBones(root: Object3D, jaw: Object3D | undefined): { jaw?: Object3D; lids: Object3D[] } {
  const lids: Object3D[] = [];
  let found = jaw;
  root.traverse((node) => {
    if ((node as Mesh).isMesh) return;
    if (!found && /jaw/i.test(node.name) && !/upper|mesh|geo/i.test(node.name)) found = node;
    // A lid under another lid turns with it already.
    if (/lid/i.test(node.name) && !/low|bot|mesh|geo/i.test(node.name) && !lids.some((lid) => isUnder(node, lid)))
      lids.push(node);
  });
  return { ...(found ? { jaw: found } : {}), lids };
}

function isUnder(node: Object3D, ancestor: Object3D): boolean {
  for (let at = node.parent; at; at = at.parent) if (at === ancestor) return true;
  return false;
}

/**
 * Turns `node` from where it rests about the viewer's left-right axis: the model faces the camera, so a
 * positive turn swings what is in front of the bone down, opening a jaw or shutting an eyelid.
 */
function hinge(node: Object3D, turn: number): (amount: number) => void {
  node.updateWorldMatrix(true, false);
  const rest = node.quaternion.clone();
  const axis = new Vector3(1, 0, 0).applyQuaternion(node.getWorldQuaternion(new Quaternion()).invert());
  const by = new Quaternion();
  return (amount) => {
    node.quaternion.copy(rest).multiply(by.setFromAxisAngle(axis, Math.min(Math.max(amount, 0), 1) * turn));
  };
}

/** Which way what `bone` carries reaches from it, 1 to +X or -1: raising a wing or an ear follows it. */
function reach(root: Object3D, bone: Object3D): 1 | -1 {
  const pivot = bone.getWorldPosition(new Vector3());
  const at = new Vector3();
  let sum = 0;
  root.traverse((node) => {
    const mesh = node as SkinnedMesh;
    const joints = mesh.isSkinnedMesh ? mesh.geometry.getAttribute('skinIndex') : undefined;
    const weights = mesh.isSkinnedMesh ? mesh.geometry.getAttribute('skinWeight') : undefined;
    const joint = mesh.isSkinnedMesh ? mesh.skeleton.bones.indexOf(bone as Bone) : -1;
    if (!joints || !weights || joint < 0) return;
    const places = mesh.geometry.getAttribute('position');
    for (let i = 0; i < places.count; i++)
      for (let k = 0; k < 4; k++)
        if (joints.getComponent(i, k) === joint)
          sum += weights.getComponent(i, k) * (at.fromBufferAttribute(places, i).x - pivot.x);
  });
  return sum < 0 ? -1 : 1;
}

/**
 * Moves the body's parts (PANT-4483) as the Meet camera's renderer does: each turns about the viewer's axes on top
 * of what carries it, the body and neck carry the head, and breathing lifts the body.
 */
function bodyMover(root: Object3D, height: number): ((pose: FacePose, still: boolean) => void) | undefined {
  const bones: { name: string; depth: number; node: Object3D }[] = [];
  root.traverse((node) => {
    if ((node as Mesh).isMesh) return;
    let depth = 0;
    for (let at = node.parent; at; at = at.parent) depth += 1;
    bones.push({ name: node.name, depth, node });
  });
  const parts = rigBones(bones);
  if (!parts.has('head')) return undefined;
  const moved = [...parts].map(([part, { node }]) => {
    const carrier = node.parent?.getWorldQuaternion(new Quaternion()) ?? new Quaternion();
    return {
      part,
      node,
      rest: node.quaternion.clone(),
      place: node.position.clone(),
      carrier,
      back: carrier.clone().invert(),
      scale: node.parent?.getWorldScale(new Vector3()).y || 1,
      side: /^(wing|ear)/.test(part) ? reach(root, node) : 1,
    };
  });
  const none: FaceTurn = { yaw: 0, pitch: 0, roll: 0 };
  const euler = new Euler();
  const by = new Quaternion();
  const up = new Vector3();
  return (pose, still) => {
    const turns = still ? {} : (pose.parts ?? {});
    const head = { yaw: pose.yaw, pitch: pose.pitch, roll: pose.roll };
    for (const under of ['body', 'neck'] as const satisfies readonly RigPart[]) {
      const turn = parts.has(under) ? turns[under] : undefined;
      if (!turn) continue;
      head.yaw -= turn.yaw;
      head.pitch -= turn.pitch;
      head.roll -= turn.roll;
    }
    for (const { part, node, rest, place, carrier, back, scale, side } of moved) {
      const turn = part === 'head' ? head : (turns[part] ?? none);
      euler.set(-turn.pitch * RAD, turn.yaw * side * RAD, turn.roll * side * RAD, 'YXZ');
      by.setFromEuler(euler);
      node.quaternion.copy(back).multiply(by).multiply(carrier).multiply(rest);
      if (part !== 'body') continue;
      // The renderer's radius is the framed height over 2.6.
      up.set(0, still ? 0 : ((pose.lift ?? 0) * height) / 2.6 / scale, 0).applyQuaternion(back);
      node.position.copy(place).add(up);
    }
  };
}

const weightOf = (pose: FacePose, control: FaceControl) => pose.weights[control] ?? 0;

function vrmRig(vrm: VRM): Rig {
  VRMUtils.rotateVRM0(vrm);
  // A VRM 0 faces the other way in its own space, so turns about its x and z axes are mirrored.
  const side = vrm.meta.metaVersion === '0' ? -1 : 1;
  const bone = (name: Parameters<typeof vrm.humanoid.getNormalizedBoneNode>[0]) =>
    vrm.humanoid.getNormalizedBoneNode(name);
  const head = bone('head');
  const neck = bone('neck');
  const chest = bone('chest') ?? bone('spine');
  const leftArm = bone('leftUpperArm');
  const rightArm = bone('rightUpperArm');
  if (leftArm) leftArm.rotation.z = -ARMS_DOWN * side;
  if (rightArm) rightArm.rotation.z = ARMS_DOWN * side;
  vrm.update(0);
  vrm.scene.updateMatrixWorld(true);

  const at = (head ?? vrm.scene).getWorldPosition(new Vector3());
  const top = new Box3().setFromObject(vrm.scene).max.y;
  // From the base of the skull to the top of the hair, horns or ears; wings above that are left out.
  const tall = Math.min(Math.max(top - at.y, 0.12), Math.max(at.y * 0.35, 0.2));
  const target = new Object3D();
  if (vrm.lookAt) vrm.lookAt.target = target;
  // No mouth shape: the humanoid jaw opens with the voice. No blink: the eyelid bones shut.
  const has = (name: string) => (vrm.expressionManager?.getExpression(name) ?? null) !== null;
  const jawBone = bone('jaw');
  const openJaw = jawBone && !['aa', 'ih', 'ou', 'ee', 'oh'].some(has) ? hinge(jawBone, JAW_TURN) : undefined;
  const shutLids = has('blink') ? [] : namedBones(vrm.scene, undefined).lids.map((lid) => hinge(lid, LID_TURN));

  const move: Move = (pose, seconds, delta, still) => {
    const set = (name: string, weight: number) =>
      vrm.expressionManager?.setValue(name, Math.min(Math.max(weight, 0), 1));
    set('happy', weightOf(pose, 'smile'));
    set('sad', weightOf(pose, 'frown'));
    set('angry', weightOf(pose, 'browDown') * 0.6);
    set('surprised', (weightOf(pose, 'browUp') + weightOf(pose, 'eyesWide')) * 0.4);
    set('blink', weightOf(pose, 'blink'));
    const shapes = mouthFor(
      {
        aa: weightOf(pose, 'aa'),
        ih: weightOf(pose, 'ih'),
        ou: weightOf(pose, 'ou'),
        ee: weightOf(pose, 'ee'),
        oh: weightOf(pose, 'oh'),
      },
      (shape) => (vrm.expressionManager?.getExpression(shape) ?? null) !== null,
    );
    for (const [shape, weight] of Object.entries(shapes)) set(shape, weight);
    openJaw?.(weightOf(pose, 'jawOpen'));
    for (const shut of shutLids) shut(weightOf(pose, 'blink'));

    // The neck takes a third of each turn, so the head does not swivel on a stiff neck.
    for (const [node, share] of [
      [neck, neck ? 0.35 : 0],
      [head, neck ? 0.65 : 1],
    ] as const) {
      node?.rotation.set(
        -pose.pitch * RAD * share * side,
        pose.yaw * RAD * share,
        pose.roll * RAD * share * side,
        'YXZ',
      );
    }
    if (chest) chest.rotation.x = still ? 0 : Math.sin(seconds * 1.6) * 0.012 * side;

    // The eyes rest on whoever is watching and move from there: the face's own left is the watcher's right.
    const across = weightOf(pose, 'lookLeft') - weightOf(pose, 'lookRight');
    const up = weightOf(pose, 'lookUp') - weightOf(pose, 'lookDown');
    target.position.set(
      at.x + Math.tan(across * EYE_TURN * RAD) * 2,
      at.y + tall * 0.35 + Math.tan(up * EYE_TURN * RAD) * 2,
      at.z + 2,
    );
    target.updateMatrixWorld();
    vrm.update(still ? 0 : delta);
  };
  return {
    root: vrm.scene,
    move,
    frame: { centre: new Vector3(at.x, at.y + tall * 0.15, at.z), height: tall * 2.15 },
  };
}

/** Any other rigged head: its face shapes are found by name, and the head (or the whole model) turns. */
function morphRig(root: Object3D, vrmJaw?: Object3D): Rig {
  const names: { name: string }[] = [];
  const places: { mesh: Mesh; slot: number }[][] = [];
  const index = new Map<string, number>();
  root.traverse((node) => {
    const mesh = node as Mesh;
    for (const [name, slot] of Object.entries(mesh.morphTargetDictionary ?? {})) {
      let at = index.get(name);
      if (at === undefined) {
        at = names.length;
        index.set(name, at);
        names.push({ name });
        places.push([]);
      }
      places[at]?.push({ mesh, slot });
    }
  });
  const controls: FaceControls = bindControls({ morphs: names, expressions: {} });
  // A model with the mouth shapes is moved by them, never by them and the plain jaw at once.
  if (controls.aa) for (const plain of ['jawOpen', 'mouthRound', 'mouthWide'] as const) delete controls[plain];
  const bones = namedBones(root, vrmJaw);
  const jawBone = controls.jawOpen || controls.aa ? undefined : bones.jaw;
  const lidBones = controls.blink ? [] : bones.lids;
  if (Object.keys(controls).length === 0 && !jawBone && lidBones.length === 0) {
    throw new Error('The model has no face to move.');
  }

  root.updateMatrixWorld(true);
  const box = new Box3().setFromObject(root);
  const size = box.getSize(new Vector3());
  const centre = box.getCenter(new Vector3());
  const body = size.y > size.x * 2.2;
  const height = body ? size.y * 0.3 : Math.max(size.y, size.x) * 1.15;
  const moveBody = bodyMover(root, height);
  const turned = new Object3D();
  if (!moveBody) {
    // No head bone: the whole model turns about its middle.
    turned.position.copy(centre);
    turned.updateMatrixWorld(true);
    turned.attach(root);
  }
  const openJaw = jawBone ? hinge(jawBone, JAW_TURN) : undefined;
  const shutLids = lidBones.map((lid) => hinge(lid, LID_TURN));
  const total = new Float32Array(names.length);

  const move: Move = (pose, seconds, _delta, still) => {
    total.fill(0);
    for (const [control, binds] of Object.entries(controls)) {
      const weight = weightOf(pose, control as FaceControl);
      for (const bind of binds) total[bind.morph] = (total[bind.morph] ?? 0) + weight * bind.weight;
    }
    places.forEach((list, i) => {
      for (const { mesh, slot } of list) {
        if (mesh.morphTargetInfluences) mesh.morphTargetInfluences[slot] = Math.min(total[i] ?? 0, 1);
      }
    });
    openJaw?.(weightOf(pose, 'jawOpen'));
    for (const shut of shutLids) shut(weightOf(pose, 'blink'));
    if (moveBody) return moveBody(pose, still);
    const breath = still ? 0 : Math.sin(seconds * 1.6) * 0.006;
    turned.rotation.set(-pose.pitch * RAD + breath, pose.yaw * RAD, pose.roll * RAD, 'YXZ');
  };
  // A whole body is framed at its head and shoulders; a bust or a head is framed whole.
  if (body) centre.y = box.max.y - height * 0.45;
  return { root: moveBody ? root : turned, move, frame: { centre, height } };
}

/** Opens `bytes` on `canvas`. Throws when the browser cannot draw it or the model has no face to move. */
export async function openFaceScene(canvas: HTMLCanvasElement, bytes: ArrayBuffer): Promise<FaceScene> {
  const renderer = new WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: 'low-power' });
  try {
    const rig = await rigOf(bytes);
    rig.root.traverse((node) => {
      // The face fills the picture, and a moved shape can leave the box it was measured with.
      node.frustumCulled = false;
    });

    const scene = new Scene();
    scene.add(rig.root);
    const key = new DirectionalLight(0xffffff, 2.2);
    key.position.set(0.6, 1.2, 2);
    scene.add(key, new AmbientLight(0xffffff, 1.1));
    const camera = new PerspectiveCamera(FIELD_OF_VIEW, 1, 0.01, 1000);
    const { centre, height } = rig.frame;
    const away = height / 2 / Math.tan((FIELD_OF_VIEW / 2) * RAD);
    camera.near = away / 50;
    camera.far = away * 20;
    camera.position.set(centre.x, centre.y, centre.z + away);
    camera.lookAt(centre);
    camera.updateProjectionMatrix();

    let last: number | undefined;
    return {
      draw(pose, nowMs, still) {
        const delta = last === undefined ? 0 : Math.min((nowMs - last) / 1000, 0.1);
        last = nowMs;
        rig.move(pose, nowMs / 1000, delta, still);
        renderer.render(scene, camera);
      },
      resize(width, height, ratio) {
        renderer.setPixelRatio(ratio);
        renderer.setSize(width, height, false);
        camera.aspect = width / height;
        camera.updateProjectionMatrix();
      },
      dispose() {
        VRMUtils.deepDispose(rig.root);
        renderer.dispose();
      },
    };
  } catch (error) {
    renderer.dispose();
    throw error;
  }
}
