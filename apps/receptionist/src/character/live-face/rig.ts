// The parts of a body the live face moves (PANT-4483), and the names their bones go by. The Meet camera's reader
// (`model.ts`) and the page's three.js scene both find them here, so a model moves the same in both.

export const RIG_PARTS = [
  'body',
  'neck',
  'head',
  'wingLeft',
  'wingRight',
  'earLeft',
  'earRight',
  'tail1',
  'tail2',
  'tail3',
  'tail4',
] as const;
export type RigPart = (typeof RIG_PARTS)[number];

const sided = (what: string, long: string, short: string) =>
  new RegExp(`(?:${long}|(?:^|[_. -])${short})[_. -]?${what}$|(?:^|[^a-z])${what}[_. -]?(?:${long}|${short})$`, 'i');

/** Bone names by part, the better name first: a chest moves the body better than a spine does. */
const NAMES: readonly (readonly [RigPart, RegExp])[] = [
  ['body', /(^|[^a-z])chest$/i],
  ['body', /(^|[^a-z])(?:body|spine)$/i],
  ['neck', /(^|[^a-z])neck$/i],
  ['head', /(^|[^a-z])head$/i],
  ['wingLeft', sided('wing', 'left', 'l')],
  ['wingRight', sided('wing', 'right', 'r')],
  ['earLeft', sided('ear', 'left', 'l')],
  ['earRight', sided('ear', 'right', 'r')],
];
const TAIL = /(^|[^a-z])tail[_. -]?\d*$/i;
const NOT_BONE = /mesh|geo/i;

/**
 * The bones that are parts, among `bones` (nodes that draw nothing, by name and by how deep they sit in the
 * tree). A tail is its first four bones, from the body outwards. A part the model lacks is left out.
 */
export function rigBones<T extends { name: string; depth: number }>(bones: readonly T[]): Map<RigPart, T> {
  const usable = bones.filter((bone) => !NOT_BONE.test(bone.name));
  const found = new Map<RigPart, T>();
  for (const [part, name] of NAMES) {
    const bone = found.has(part) ? undefined : usable.find((candidate) => name.test(candidate.name));
    if (bone) found.set(part, bone);
  }
  usable
    .filter((bone) => TAIL.test(bone.name))
    .sort((a, b) => a.depth - b.depth)
    .slice(0, 4)
    .forEach((bone, i) => {
      found.set(`tail${i + 1}` as RigPart, bone);
    });
  return found;
}
