// Release versions (PANT-3318): `X.Y.Z` with an optional `-pre.N` part, as in package.json and the
// release tags `vX.Y.Z`. A prerelease sorts before its release.

const VERSION = /^(\d{1,6})\.(\d{1,6})\.(\d{1,6})(?:-([0-9A-Za-z.-]{1,40}))?$/;

/** True for a version a release can carry. */
export function isVersion(value: string): boolean {
  return VERSION.test(value);
}

/** `v1.2.3` or `1.2.3` as `1.2.3`; undefined when it is not a version. */
export function versionOfTag(tag: string): string | undefined {
  const bare = tag.startsWith('v') ? tag.slice(1) : tag;
  return isVersion(bare) ? bare : undefined;
}

function comparePre(a: string | undefined, b: string | undefined): number {
  if (a === b) return 0;
  if (a === undefined) return 1;
  if (b === undefined) return -1;
  const left = a.split('.');
  const right = b.split('.');
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const x = left[i];
    const y = right[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const nx = /^\d+$/.test(x) ? Number(x) : undefined;
    const ny = /^\d+$/.test(y) ? Number(y) : undefined;
    if (nx !== undefined && ny !== undefined) {
      if (nx !== ny) return nx < ny ? -1 : 1;
    } else if (nx !== undefined) return -1;
    else if (ny !== undefined) return 1;
    else if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

/** Negative when `a` is older than `b`, positive when newer, 0 when the same. Throws on a non-version. */
export function compareVersions(a: string, b: string): number {
  const x = VERSION.exec(a);
  const y = VERSION.exec(b);
  if (x === null || y === null) throw new Error(`not a version: ${x === null ? a : b}`);
  for (let i = 1; i <= 3; i++) {
    const d = Number(x[i]) - Number(y[i]);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return comparePre(x[4], y[4]);
}
