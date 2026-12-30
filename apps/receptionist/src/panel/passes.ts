// The passes of the Google Meet side panel (PANT-4315, D197), and the project number its page hands to Google.
//
// A browser sends no sign-in into another site's frame, so the panel has a pass of its own: a signed-in person approves
// the short code it shows, once per browser. Trust rules:
// - a pass is no session and no token: it is looked up here and nowhere else, so on every other route it is a wrong
//   token. What it opens is the panel's few routes (`control/ui/panel-route.ts`), for one receptionist;
// - only its SHA-256 digest is stored, in `<home>/meet-panel.json` (mode 0600). It is shown once, to that browser;
// - it runs out after thirty days, is listed, and can be withdrawn. Signing out the browser that approved it withdraws
//   it too. Every request reads the file, so a withdrawn pass
//   is refused on the next one, without a restart.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readPrivateFile, withHomeLock, writePrivateFile } from '../home/private-file.js';
import type { HomePath } from '../home/resolve.js';

/** The page Google Meet loads in its side panel, on the operator listener only. */
export const PANEL_PAGE = '/meet-panel';
/** The one thing loaded from Google, and only by this page, and only in a frame. */
export const MEET_KIT = 'https://www.gstatic.com/meetjs/addons/1.1.0/meet.addons.js';
export const PANEL_FILE = 'meet-panel.json';
export const PASS_MS = 30 * 24 * 60 * 60 * 1000;
export const PASS_ID = /^panel_[0-9a-f]{16}$/;

export interface PanelPass {
  id: string;
  /** The one receptionist it was approved for. */
  receptionist: string;
  /** The signed-in browser session that approved it; signing that one out withdraws the pass. */
  approvedBy: string;
  /** The browser, in words of our own ("Chrome on Linux"). */
  device: string;
  createdAt: string;
  expiresAt: string;
}

interface PassRecord extends PanelPass {
  hash: string;
}

interface PanelFile {
  projectNumber?: string;
  passes: PassRecord[];
}

const digest = (pass: string): Buffer => createHash('sha256').update(pass, 'utf8').digest();
const isLive = (pass: PanelPass, now: Date): boolean => Date.parse(pass.expiresAt) > now.getTime();
const shown = ({ hash: _hash, ...pass }: PassRecord): PanelPass => pass;

function read(home: HomePath): PanelFile {
  const text = readPrivateFile(home, PANEL_FILE);
  if (text === undefined) return { passes: [] };
  const { projectNumber, passes } = JSON.parse(text) as { projectNumber?: unknown; passes?: unknown };
  if (!Array.isArray(passes)) throw new Error(`${PANEL_FILE} is not a list of passes.`);
  return { ...(typeof projectNumber === 'string' ? { projectNumber } : {}), passes: passes as PassRecord[] };
}

function change<T>(home: HomePath, fn: (file: PanelFile) => T): T {
  return withHomeLock(home, PANEL_FILE, () => {
    const file = read(home);
    const result = fn(file);
    writePrivateFile(home, PANEL_FILE, `${JSON.stringify(file, null, 2)}\n`);
    return result;
  });
}

export const newPassId = (): string => `panel_${randomBytes(8).toString('hex')}`;

/** Makes a pass and returns it, once, with its record. What ran out is dropped in the same write. */
export function createPass(
  home: HomePath,
  {
    receptionist,
    device,
    approvedBy,
    id = newPassId(),
  }: Pick<PanelPass, 'receptionist' | 'device' | 'approvedBy'> & { id?: string },
  now: Date = new Date(),
): { pass: string; record: PanelPass } {
  const pass = randomBytes(32).toString('base64url');
  const record: PassRecord = {
    id,
    receptionist,
    device,
    approvedBy,
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + PASS_MS).toISOString(),
    hash: digest(pass).toString('hex'),
  };
  change(home, (file) => {
    file.passes = [...file.passes.filter((one) => isLive(one, now)), record];
  });
  return { pass, record: shown(record) };
}

/** The passes of one receptionist that have not run out, the oldest first; never a pass or its digest. */
export function listPasses(home: HomePath, receptionist: string, now: Date = new Date()): PanelPass[] {
  return read(home)
    .passes.filter((one) => one.receptionist === receptionist && isLive(one, now))
    .map(shown);
}

/** Takes the pass `id` of `receptionist` away; false when there is none. */
export function withdrawPass(home: HomePath, receptionist: string, id: string): boolean {
  return change(home, (file) => {
    const before = file.passes.length;
    file.passes = file.passes.filter((one) => one.id !== id || one.receptionist !== receptionist);
    return file.passes.length < before;
  });
}

/** Takes away every pass the browser session `approvedBy` approved: it was signed out. */
export function withdrawApprovedBy(home: HomePath, approvedBy: string): void {
  if (!read(home).passes.some((one) => one.approvedBy === approvedBy)) return;
  change(home, (file) => {
    file.passes = file.passes.filter((one) => one.approvedBy !== approvedBy);
  });
}

/** The pass a browser presented, when it is one that still holds. Digests are compared in constant time. */
export function passOf(home: HomePath, presented: string, now: Date = new Date()): PanelPass | undefined {
  const wanted = digest(presented);
  let found: PanelPass | undefined;
  for (const one of read(home).passes) {
    const stored = Buffer.from(one.hash, 'hex');
    if (stored.length === wanted.length && timingSafeEqual(stored, wanted) && isLive(one, now)) found = shown(one);
  }
  return found;
}

/** The number of the operator's Google project, which Google's kit asks for. It is no secret. */
export const projectNumberOf = (home: HomePath): string | undefined => read(home).projectNumber;

export function setProjectNumber(home: HomePath, projectNumber: string): void {
  change(home, (file) => {
    file.projectNumber = projectNumber;
  });
}
