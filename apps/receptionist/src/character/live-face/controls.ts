// Binds the live face's few controls (smile, blink, jaw and so on) to a model's own morph targets
// (PANT-3170). A VRM says which morphs make each expression; any other model is matched by its morph
// names, which covers the OpenXR face set (the GNM test head) and the ARKit blendshape names most
// character makers export. The five mouth shapes and the gaze (PANT-3422) bind to a VRM's own aa, ih, ou,
// ee, oh and look presets, to VRoid and VRChat viseme morphs, or are put together from ARKit and OpenXR
// mouth and eye morphs. A model with none of the jaw or mouth morphs opens its jaw bone instead, and one
// with no blink morph shuts its eyelid bones (PANT-3455); one with neither bone does without.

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
  'aa',
  'ih',
  'ou',
  'ee',
  'oh',
  'lookLeft',
  'lookRight',
  'lookUp',
  'lookDown',
  'breathe',
] as const;
export type FaceControl = (typeof FACE_CONTROLS)[number];
/** The five VRM mouth shapes. A model that can make them is moved by them instead of jawOpen, mouthRound and mouthWide. */
export const MOUTH_SHAPES = ['aa', 'ih', 'ou', 'ee', 'oh'] as const satisfies readonly FaceControl[];
/** The older mouth controls, moved from the voice's loudness alone, for models without the shapes. */
export const PLAIN_MOUTH = ['jawOpen', 'mouthRound', 'mouthWide'] as const satisfies readonly FaceControl[];

export interface MorphBind {
  morph: number;
  weight: number;
}
/** What binding needs of a model: its morph names and, for a VRM, its expressions. */
export interface MorphSource {
  readonly morphs: readonly { readonly name: string }[];
  readonly expressions: Readonly<Record<string, readonly MorphBind[]>>;
  /** Morphs made from the jaw and eyelid bones, used only where the model's own morphs cannot open or shut. */
  readonly bones?: Partial<
    Record<'jaw' | 'lids' | 'lookLeft' | 'lookRight' | 'lookUp' | 'lookDown', readonly number[]>
  >;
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
  aa: [['aa', 1]],
  ih: [['ih', 1]],
  ou: [['ou', 1]],
  ee: [['ee', 1]],
  oh: [['oh', 1]],
  lookLeft: [['lookleft', 1]],
  lookRight: [['lookright', 1]],
  lookUp: [['lookup', 1]],
  lookDown: [['lookdown', 1]],
  breathe: [],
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
  // The mouth shapes: VRoid (Fcl_MTH_A) and VRChat (vrc.v_aa) visemes, then OpenXR, then ARKit.
  aa: [
    ['fclmtha', 1],
    ['vrcvaa', 1],
    ['jawdrop', 0.75],
    ['lowerlipdepressorl', 0.3],
    ['lowerlipdepressorr', 0.3],
    ['jawopen', 0.75],
    ['mouthlowerdownleft', 0.3],
    ['mouthlowerdownright', 0.3],
    ['mouthlowerdownl', 0.3],
    ['mouthlowerdownr', 0.3],
  ],
  ih: [
    ['fclmthi', 1],
    ['vrcvih', 1],
    ['jawdrop', 0.2],
    ['lipstretcherl', 0.6],
    ['lipstretcherr', 0.6],
    ['lipcornerpullerl', 0.3],
    ['lipcornerpullerr', 0.3],
    ['jawopen', 0.2],
    ['mouthstretchleft', 0.6],
    ['mouthstretchright', 0.6],
    ['mouthstretchl', 0.6],
    ['mouthstretchr', 0.6],
    ['mouthsmileleft', 0.3],
    ['mouthsmileright', 0.3],
    ['mouthsmilel', 0.3],
    ['mouthsmiler', 0.3],
  ],
  ou: [
    ['fclmthu', 1],
    ['vrcvou', 1],
    ['jawdrop', 0.15],
    ['lippuckerl', 0.9],
    ['lippuckerr', 0.9],
    ['lipfunnelerlb', 0.4],
    ['lipfunnelerlt', 0.4],
    ['lipfunnelerrb', 0.4],
    ['lipfunnelerrt', 0.4],
    ['jawopen', 0.15],
    ['mouthpucker', 0.9],
    ['mouthfunnel', 0.4],
  ],
  ee: [
    ['fclmthe', 1],
    ['vrcve', 1],
    ['jawdrop', 0.4],
    ['lipstretcherl', 0.5],
    ['lipstretcherr', 0.5],
    ['lowerlipdepressorl', 0.2],
    ['lowerlipdepressorr', 0.2],
    ['jawopen', 0.4],
    ['mouthstretchleft', 0.5],
    ['mouthstretchright', 0.5],
    ['mouthstretchl', 0.5],
    ['mouthstretchr', 0.5],
    ['mouthlowerdownleft', 0.2],
    ['mouthlowerdownright', 0.2],
  ],
  oh: [
    ['fclmtho', 1],
    ['vrcvoh', 1],
    ['jawdrop', 0.5],
    ['lipfunnelerlb', 0.8],
    ['lipfunnelerlt', 0.8],
    ['lipfunnelerrb', 0.8],
    ['lipfunnelerrt', 0.8],
    ['lippuckerl', 0.3],
    ['lippuckerr', 0.3],
    ['jawopen', 0.5],
    ['mouthfunnel', 0.8],
    ['mouthpucker', 0.3],
  ],
  // The gaze, to the face's own left and right: OpenXR, then ARKit (one eye looks out, the other in).
  lookLeft: [
    ['eyeslookleftl', 1],
    ['eyeslookleftr', 1],
    ['eyelookoutleft', 1],
    ['eyelookinright', 1],
    ['eyelookoutl', 1],
    ['eyelookinr', 1],
  ],
  lookRight: [
    ['eyeslookrightl', 1],
    ['eyeslookrightr', 1],
    ['eyelookinleft', 1],
    ['eyelookoutright', 1],
    ['eyelookinl', 1],
    ['eyelookoutr', 1],
  ],
  lookUp: [
    ['eyeslookupl', 1],
    ['eyeslookupr', 1],
    ['eyelookupleft', 1],
    ['eyelookupright', 1],
    ['eyelookupl', 1],
    ['eyelookupr', 1],
  ],
  lookDown: [
    ['eyeslookdownl', 1],
    ['eyeslookdownr', 1],
    ['eyelookdownleft', 1],
    ['eyelookdownright', 1],
    ['eyelookdownl', 1],
    ['eyelookdownr', 1],
  ],
  // The chest filling, where a maker gave the model a shape for it.
  breathe: [
    ['breathin', 1],
    ['breathein', 1],
    ['chestexpand', 1],
  ],
};

const key = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * Finds a morph by its normalized name: an exact match, or a name that ends with the wanted one (so
 * `Face.M_F00_000_00_Fcl_jawOpen` and `blendShape1.jawOpen` both count), shortest name first.
 */
function morphsNamed(model: MorphSource, wanted: string): number[] {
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
export function bindControls(model: MorphSource): FaceControls {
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
  // Mouth shapes put together from a jaw alone are only the jaw again: such a model keeps jawOpen.
  const jaw = new Set([...morphsNamed(model, 'jawdrop'), ...morphsNamed(model, 'jawopen')]);
  const fromVrm = MOUTH_SHAPES.some((shape) => (model.expressions[shape] ?? []).length > 0);
  const lips = MOUTH_SHAPES.some((shape) => controls[shape]?.some((bind) => !jaw.has(bind.morph)));
  if (!fromVrm && !lips) for (const shape of MOUTH_SHAPES) delete controls[shape];
  // No jaw or mouth morph at all: the jaw bone opens with the voice. No blink morph: the eyelid bones shut.
  const bone = (morphs: readonly number[] | undefined) => (morphs ?? []).map((morph) => ({ morph, weight: 1 }));
  if (!controls.jawOpen && !MOUTH_SHAPES.some((shape) => controls[shape]) && model.bones?.jaw?.length) {
    controls.jawOpen = bone(model.bones.jaw);
  }
  if (!controls.blink && model.bones?.lids?.length) controls.blink = bone(model.bones.lids);
  for (const direction of ['lookLeft', 'lookRight', 'lookUp', 'lookDown'] as const) {
    const targets = model.bones?.[direction];
    if (!controls[direction] && targets?.length) controls[direction] = bone(targets);
  }
  return controls;
}
