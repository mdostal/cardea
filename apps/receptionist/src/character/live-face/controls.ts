// Binds the live face's few controls (smile, blink, jaw and so on) to a model's own morph targets
// (PANT-3170). A VRM says which morphs make each expression; any other model is matched by its morph
// names, which covers the OpenXR face set (the GNM test head) and the ARKit blendshape names most
// character makers export.
import type { FaceModel } from './model.js';

/** What the face driver moves. Each control runs 0..1. */
export const FACE_CONTROLS = [
  'smile',
  'frown',
  'browUp',
  'browDown',
  'eyesWide',
  'blink',
  'jawOpen',
  'mouthRound',
  'mouthWide',
] as const;
export type FaceControl = (typeof FACE_CONTROLS)[number];

export interface MorphBind {
  morph: number;
  weight: number;
}
export type FaceControls = Partial<Record<FaceControl, MorphBind[]>>;

/** VRM expression presets for each control, with how much of the preset the control adds. */
const VRM_PRESETS: Record<FaceControl, [string, number][]> = {
  smile: [['happy', 1]],
  frown: [['sad', 1]],
  browUp: [['surprised', 0.5]],
  browDown: [['angry', 0.6]],
  eyesWide: [['surprised', 0.5]],
  blink: [['blink', 1]],
  jawOpen: [['aa', 1]],
  mouthRound: [
    ['ou', 0.6],
    ['oh', 0.4],
  ],
  mouthWide: [
    ['ee', 0.6],
    ['ih', 0.4],
  ],
};

/** Morph names for each control: OpenXR face expressions first, then ARKit blendshapes. */
const NAMES: Record<FaceControl, [string, number][]> = {
  smile: [
    ['lipcornerpullerl', 1],
    ['lipcornerpullerr', 1],
    ['cheekraiserl', 0.5],
    ['cheekraiserr', 0.5],
    ['mouthsmileleft', 1],
    ['mouthsmileright', 1],
    ['mouthsmilel', 1],
    ['mouthsmiler', 1],
    ['mouthsmile', 1],
  ],
  frown: [
    ['lipcornerdepressorl', 1],
    ['lipcornerdepressorr', 1],
    ['mouthfrownleft', 1],
    ['mouthfrownright', 1],
    ['mouthfrownl', 1],
    ['mouthfrownr', 1],
  ],
  browUp: [
    ['innerbrowraiserl', 1],
    ['innerbrowraiserr', 1],
    ['outerbrowraiserl', 0.7],
    ['outerbrowraiserr', 0.7],
    ['browinnerup', 1],
    ['browouterupleft', 0.7],
    ['browouterupright', 0.7],
    ['browouterupl', 0.7],
    ['browouterupr', 0.7],
  ],
  browDown: [
    ['browlowererl', 1],
    ['browlowererr', 1],
    ['browdownleft', 1],
    ['browdownright', 1],
    ['browdownl', 1],
    ['browdownr', 1],
  ],
  eyesWide: [
    ['upperlidraiserl', 1],
    ['upperlidraiserr', 1],
    ['eyewideleft', 1],
    ['eyewideright', 1],
    ['eyewidel', 1],
    ['eyewider', 1],
  ],
  blink: [
    ['eyesclosedl', 1],
    ['eyesclosedr', 1],
    ['eyeblinkleft', 1],
    ['eyeblinkright', 1],
    ['eyeblinkl', 1],
    ['eyeblinkr', 1],
  ],
  jawOpen: [
    ['jawdrop', 1],
    ['jawopen', 1],
  ],
  mouthRound: [
    ['lippuckerl', 0.8],
    ['lippuckerr', 0.8],
    ['lipfunnelerlb', 0.6],
    ['lipfunnelerlt', 0.6],
    ['lipfunnelerrb', 0.6],
    ['lipfunnelerrt', 0.6],
    ['mouthpucker', 0.8],
    ['mouthfunnel', 0.6],
  ],
  mouthWide: [
    ['lipstretcherl', 1],
    ['lipstretcherr', 1],
    ['mouthstretchleft', 1],
    ['mouthstretchright', 1],
    ['mouthstretchl', 1],
    ['mouthstretchr', 1],
  ],
};

const key = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * Finds a morph by its normalized name: an exact match, or a name that ends with the wanted one (so
 * `Face.M_F00_000_00_Fcl_jawOpen` and `blendShape1.jawOpen` both count), shortest name first.
 */
function morphsNamed(model: FaceModel, wanted: string): number[] {
  const exact: number[] = [];
  const suffix: number[] = [];
  model.morphs.forEach((morph, i) => {
    const name = key(morph.name);
    if (name === wanted) exact.push(i);
    else if (wanted.length >= 6 && name.endsWith(wanted)) suffix.push(i);
  });
  return exact.length > 0 ? exact : suffix;
}

/** Binds each control to the model's morphs; a control the model cannot make is left out. */
export function bindControls(model: FaceModel): FaceControls {
  const controls: FaceControls = {};
  for (const control of FACE_CONTROLS) {
    const binds = new Map<number, number>();
    const add = (morph: number, weight: number) => binds.set(morph, Math.min((binds.get(morph) ?? 0) + weight, 1));
    for (const [preset, share] of VRM_PRESETS[control]) {
      for (const bind of model.expressions[preset] ?? []) add(bind.morph, bind.weight * share);
    }
    if (binds.size === 0) {
      for (const [name, weight] of NAMES[control]) {
        for (const morph of morphsNamed(model, name)) add(morph, weight);
      }
    }
    const list = [...binds].filter(([, weight]) => weight > 0).map(([morph, weight]) => ({ morph, weight }));
    if (list.length > 0) controls[control] = list;
  }
  return controls;
}
