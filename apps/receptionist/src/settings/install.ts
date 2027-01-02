// The install-level settings document (B5.14): `{ public_base_url? }`, stored in the registry file.
// The stored address is what `doctor` checks when the public listener is on; the environment
// variable CARDEA_PUBLIC_BASE_URL stays as the fallback for an install that has stored none.
import { existsSync, lstatSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { CONCIERGE_POLL_SECONDS, isClientId } from '../adapters/calendar/google/index.js';
import { DEFAULT_FLAYR_BASE_URL } from '../adapters/character/flayr-http.js';
import {
  parseSignUpLinks,
  parseSignUpReferrals,
  SIGN_UP_LINKS_KEY,
  SIGN_UP_REFERRALS_KEY,
} from '../adapters/sign-up-links.js';
import { claimFolder } from '../adapters/storage/fs-store.js';
import { checkResticRepository } from '../adapters/storage/restic.js';
import type { HomePath } from '../home/resolve.js';
import { catalogue } from '../knowledge/catalogue.js';
import { isPublicHttps } from '../net/public-get.js';
import { PROJECT } from '../project.js';
import { INSTANCE_DB, openSystemStore, type SystemStore } from '../store/system-store.js';
import { validateOwnUrl } from '../tunnel/own-url.js';
import { INSTALL_APPROVAL_WAIT_MINUTES } from './approval-wait.js';
import { SettingsError } from './schema.js';

export const INSTALL_KEYS = [
  'public_base_url',
  'max_concurrent_meetings',
  'meeting_seat_mb',
  'phone_calls_at_once',
  'callers.shared_memory',
  'knowledge_levels',
  'storage_adapter',
  'storage_folder',
  'storage_restic_repository',
  'concierge.google.account',
  'concierge.google.client_id',
  'concierge.google.poll_seconds',
  'flayr.base_url',
  'approvals.wait_minutes',
  // Whether setup's sign-up links may be referral links, and the install's own pages (PANT-3528).
  'sign_up.referrals',
  'sign_up.links',
  // The public picture Google Meet shows beside the side panel; the project's own when unset (src/project.ts).
  'project.logo_url',
] as const;
export type InstallKey = (typeof INSTALL_KEYS)[number];

export const PUBLIC_BASE_URL_ENV = 'CARDEA_PUBLIC_BASE_URL';
export const DEFAULT_STORAGE_ADAPTER = 'storage.local' as const;
const STORAGE_ADAPTER_ID = /^storage\.[a-z0-9-]+$/;
const CONCIERGE_ACCOUNT_EMAIL = /^[^\s@+]+@[^\s@]+\.[^\s@]+$/;

/** Install-wide cap on simultaneous meetings across all receptionists. */
export const INSTALL_MAX_CONCURRENT_MEETINGS = { default: 5, min: 1, max: 50 } as const;

/**
 * Memory one meeting joined in a browser is budgeted, in MB (PANT-2888; docs/install-server.md). A meeting on a
 * Raspberry Pi took 515 to 638 MB; 800 leaves a quarter on top. The 1300 used before came from a Mac, whose count adds
 * the pages Chrome's processes share once per process, and it refused meetings that small machines hold.
 */
export const INSTALL_MEETING_SEAT_MB = { default: 800, min: 256, max: 8192 } as const;

/**
 * How many calls the phone account holds at once (PANT-4256; docs/phone.md). Every leg counts, on every receptionist.
 * 2 is the smallest account a carrier sells today.
 */
export const INSTALL_PHONE_CALLS_AT_ONCE = { default: 2, min: 1, max: 500 } as const;

export interface InstallDocument {
  /** An https URL with no credentials, query or fragment. */
  public_base_url?: string;
  /** Maximum simultaneous meetings across all receptionists in this install. */
  max_concurrent_meetings?: number;
  /** Memory one meeting joined in a browser is budgeted, in MB. */
  meeting_seat_mb?: number;
  /** Calls the phone account holds at once, every leg counted. */
  phone_calls_at_once?: number;
  /**
   * Caller memory sharing (D58). `keep_receptionist` is not a setting yet: nothing chooses a
   * receptionist for a known caller, so it would change nothing (PANT-2796). It comes back with the
   * story that builds that choice; `caller_last_receptionist` is already recorded for it.
   */
  callers?: {
    shared_memory: boolean;
  };
  /** Install-level storage adapter id (defaults to `storage.local`). */
  storage_adapter?: string;
  /** Folder path when `storage_adapter` is `storage.folder`. */
  storage_folder?: string;
  /** restic repository when `storage_adapter` is `storage.restic`; its password and keys are secrets. */
  storage_restic_repository?: string;
  /** Shared concierge Google Calendar account settings (s10-calendar-plus-tags). */
  concierge?: {
    google?: {
      account?: string;
      client_id?: string;
      poll_seconds?: number;
    };
  };
}

export interface InstallStorageChoice {
  adapter: string;
  folder?: string;
  /** The restic repository of `storage.restic`. */
  repository?: string;
}

type Env = Readonly<Record<string, string | undefined>>;

/** The rule a public address must meet, as the validator words it; the address is never echoed. */
function checkedPublicBaseUrl(value: string): string {
  try {
    return validateOwnUrl(value);
  } catch (error) {
    throw new SettingsError(`public_base_url: ${(error as Error).message}`);
  }
}

const INSTALL_NUMBERS = {
  max_concurrent_meetings: INSTALL_MAX_CONCURRENT_MEETINGS,
  meeting_seat_mb: INSTALL_MEETING_SEAT_MB,
  phone_calls_at_once: INSTALL_PHONE_CALLS_AT_ONCE,
  'approvals.wait_minutes': INSTALL_APPROVAL_WAIT_MINUTES,
} as const;

/** Validates one install-level setting; throws a SettingsError naming the key or the rule that failed. */
export function parseInstallSetting(key: string, value: string): { key: InstallKey; value: string } {
  if (key === 'knowledge_levels') {
    try {
      return { key, value: JSON.stringify(catalogue(value)) };
    } catch {
      throw new SettingsError(
        'knowledge_levels needs a JSON array of distinct levels including the four built-in ids and their original kinds and contact restrictions',
      );
    }
  }
  if (key === 'public_base_url') {
    return { key, value: checkedPublicBaseUrl(value) };
  }
  if (Object.hasOwn(INSTALL_NUMBERS, key)) {
    const { min, max } = INSTALL_NUMBERS[key as keyof typeof INSTALL_NUMBERS];
    const trimmed = value.trim();
    const n = Number(trimmed);
    if (!/^\d+$/.test(trimmed) || !Number.isInteger(n) || n < min || n > max) {
      throw new SettingsError(`${key} must be a whole number from ${min} to ${max}`);
    }
    return { key: key as InstallKey, value: String(n) };
  }
  if (key === 'callers.shared_memory') {
    const trimmed = value.trim().toLowerCase();
    if (trimmed === 'true' || trimmed === 'on' || trimmed === '1') return { key, value: 'true' };
    if (trimmed === 'false' || trimmed === 'off' || trimmed === '0') return { key, value: 'false' };
    throw new SettingsError(`${key} must be true or false`);
  }
  if (key === 'storage_adapter') {
    const trimmed = value.trim();
    if (!STORAGE_ADAPTER_ID.test(trimmed)) {
      throw new SettingsError('storage_adapter must be a storage adapter id such as storage.local or storage.folder');
    }
    return { key, value: trimmed };
  }
  if (key === 'storage_folder') {
    const trimmed = value.trim();
    if (trimmed.length === 0 || !isAbsolute(trimmed) || trimmed.includes('\0')) {
      throw new SettingsError('storage_folder must be an absolute folder path with no NUL bytes');
    }
    return { key, value: trimmed };
  }
  if (key === 'storage_restic_repository') {
    const trimmed = value.trim();
    const check = checkResticRepository(trimmed);
    if (!check.ok) throw new SettingsError(`storage_restic_repository: ${check.reason}`);
    return { key, value: trimmed };
  }
  if (key === 'concierge.google.account') {
    const trimmed = value.trim().toLowerCase();
    if (trimmed.length > 254 || !CONCIERGE_ACCOUNT_EMAIL.test(trimmed)) {
      throw new SettingsError('concierge.google.account must be a base email address without a + tag');
    }
    return { key, value: trimmed };
  }
  if (key === 'concierge.google.client_id') {
    const trimmed = value.trim();
    if (!isClientId(trimmed)) {
      throw new SettingsError('concierge.google.client_id must end with .apps.googleusercontent.com');
    }
    return { key, value: trimmed };
  }
  if (key === 'concierge.google.poll_seconds') {
    const { min, max } = CONCIERGE_POLL_SECONDS;
    const trimmed = value.trim();
    const n = Number(trimmed);
    if (!/^\d+$/.test(trimmed) || !Number.isInteger(n) || n < min || n > max) {
      throw new SettingsError(`concierge.google.poll_seconds must be a whole number from ${min} to ${max}`);
    }
    return { key, value: String(n) };
  }
  if (key === 'flayr.base_url') {
    let url: URL | undefined;
    try {
      url = new URL(value.trim());
    } catch {
      url = undefined;
    }
    if (url === undefined || !isPublicHttps(url) || url.port !== '' || url.href !== `${url.origin}/`) {
      throw new SettingsError('flayr.base_url must be a public https address with no path, port, query or credentials');
    }
    return { key, value: url.origin };
  }
  if (key === 'project.logo_url') {
    const url = URL.canParse(value.trim()) ? new URL(value.trim()) : undefined;
    if (url === undefined || !isPublicHttps(url) || url.hash !== '' || url.search !== '') {
      throw new SettingsError('project.logo_url must be a public https address of a picture, with no query');
    }
    return { key, value: url.href };
  }
  if (key === SIGN_UP_REFERRALS_KEY || key === SIGN_UP_LINKS_KEY) {
    try {
      return { key, value: key === SIGN_UP_REFERRALS_KEY ? parseSignUpReferrals(value) : parseSignUpLinks(value) };
    } catch (error) {
      throw new SettingsError((error as Error).message);
    }
  }
  throw new SettingsError(`that is not an install-level setting; choose one of: ${INSTALL_KEYS.join(', ')}`);
}

/** Reads `flayr.base_url` from stored install settings, defaulting to Flayr itself. */
export function installFlayrBaseUrl(stored: Readonly<Record<string, string>>): string {
  const raw = stored['flayr.base_url'];
  if (raw === undefined) return DEFAULT_FLAYR_BASE_URL;
  try {
    return parseInstallSetting('flayr.base_url', raw).value;
  } catch {
    return DEFAULT_FLAYR_BASE_URL;
  }
}

/** The `project.logo_url` install setting, the project's own logo when unset. */
export async function projectLogo(home: HomePath): Promise<string> {
  if (!existsSync(join(home, INSTANCE_DB))) return PROJECT.logo;
  const store = await openSystemStore(home);
  try {
    return (await store.installSettings())['project.logo_url'] ?? PROJECT.logo;
  } finally {
    await store.close();
  }
}

/** Reads `callers.shared_memory` from stored install settings (default true per D58). */
export function installSharedMemory(stored: Readonly<Record<string, string>>): boolean {
  return stored['callers.shared_memory'] !== 'false';
}

/** Reads the install-level storage choice from stored install settings, defaulting to `storage.local`. */
export function installStorageChoice(stored: Readonly<Record<string, string>>): InstallStorageChoice {
  const raw = stored.storage_adapter;
  const adapter = raw !== undefined && STORAGE_ADAPTER_ID.test(raw) ? raw : DEFAULT_STORAGE_ADAPTER;
  const folder = stored.storage_folder;
  const repository = stored.storage_restic_repository;
  return {
    adapter,
    ...(folder !== undefined && folder.length > 0 ? { folder } : {}),
    ...(repository !== undefined && repository.length > 0 ? { repository } : {}),
  };
}

/** Persists a non-default install-level storage choice to the registry. */
export async function saveInstallStorage(
  home: HomePath,
  choice: InstallStorageChoice,
  by: { surface?: 'cli' | 'api' | 'mcp'; osUser?: string },
): Promise<void> {
  if (choice.adapter === DEFAULT_STORAGE_ADAPTER && choice.folder === undefined) return;
  const sys = await openSystemStore(home);
  try {
    if (choice.adapter === 'storage.folder' && choice.folder) claimFolder(choice.folder, sys.instanceId);
    // The repository is stored before the adapter, so storage.restic is never chosen without one.
    if (choice.repository !== undefined) {
      await sys.setInstallSetting('storage_restic_repository', choice.repository, by);
    }
    await sys.setInstallSetting('storage_adapter', choice.adapter, by);
    if (choice.folder !== undefined) {
      await sys.setInstallSetting('storage_folder', choice.folder, by);
    }
  } finally {
    await sys.close();
  }
}

/** Reads the install-wide concurrent meeting cap from stored install settings, with its default. */
export function installMaxConcurrentMeetings(stored: Readonly<Record<string, string>>): number {
  const raw = stored.max_concurrent_meetings;
  if (raw === undefined) return INSTALL_MAX_CONCURRENT_MEETINGS.default;
  const n = Number(raw);
  const { min, max } = INSTALL_MAX_CONCURRENT_MEETINGS;
  return Number.isInteger(n) && n >= min && n <= max ? n : INSTALL_MAX_CONCURRENT_MEETINGS.default;
}

/** Reads the memory budget of one meeting in a browser from stored install settings, with its default. */
export function installMeetingSeatMb(stored: Readonly<Record<string, string>>): number {
  const n = Number(stored.meeting_seat_mb);
  const { min, max } = INSTALL_MEETING_SEAT_MB;
  return Number.isInteger(n) && n >= min && n <= max ? n : INSTALL_MEETING_SEAT_MB.default;
}

/** Reads how many calls the phone account holds at once from stored install settings, with its default. */
export function installPhoneCallsAtOnce(stored: Readonly<Record<string, string>>): number {
  const n = Number(stored.phone_calls_at_once);
  const { min, max } = INSTALL_PHONE_CALLS_AT_ONCE;
  return Number.isInteger(n) && n >= min && n <= max ? n : INSTALL_PHONE_CALLS_AT_ONCE.default;
}

/** Opens the registry of an initialised home; a check or a setting never creates one. */
export async function openInstalledRegistry(home: HomePath): Promise<SystemStore> {
  try {
    lstatSync(join(home, INSTANCE_DB));
  } catch {
    throw new SettingsError(`${home} holds no Cardea instance; run cardea init`);
  }
  return openSystemStore(home);
}

/** The install-level document as stored. */
export async function readInstallDocument(registry: SystemStore): Promise<InstallDocument> {
  const stored = await registry.installSettings();
  const doc: InstallDocument = {
    callers: {
      shared_memory: installSharedMemory(stored),
    },
  };
  if (stored.public_base_url !== undefined) doc.public_base_url = stored.public_base_url;
  if (stored.max_concurrent_meetings !== undefined) {
    doc.max_concurrent_meetings = installMaxConcurrentMeetings(stored);
  }
  if (stored.meeting_seat_mb !== undefined) doc.meeting_seat_mb = installMeetingSeatMb(stored);
  if (stored.phone_calls_at_once !== undefined) doc.phone_calls_at_once = installPhoneCallsAtOnce(stored);
  if (stored.storage_adapter !== undefined) doc.storage_adapter = stored.storage_adapter;
  if (stored.storage_folder !== undefined) doc.storage_folder = stored.storage_folder;
  if (stored.storage_restic_repository !== undefined) doc.storage_restic_repository = stored.storage_restic_repository;
  const conciergeAccount = stored['concierge.google.account'];
  const conciergeClientId = stored['concierge.google.client_id'];
  const conciergePollRaw = stored['concierge.google.poll_seconds'];
  if (conciergeAccount !== undefined || conciergeClientId !== undefined || conciergePollRaw !== undefined) {
    const pollNum = conciergePollRaw !== undefined ? Number(conciergePollRaw) : undefined;
    doc.concierge = {
      google: {
        ...(conciergeAccount === undefined ? {} : { account: conciergeAccount }),
        ...(conciergeClientId === undefined ? {} : { client_id: conciergeClientId }),
        ...(pollNum !== undefined && Number.isInteger(pollNum) ? { poll_seconds: pollNum } : {}),
      },
    };
  }
  return doc;
}

export interface InstallFinding {
  id: 'install.public_base_url';
  level: 'ok' | 'warn' | 'fail';
  message: string;
  fix?: string;
}

const SET_COMMAND = 'Run cardea settings install set public_base_url <https address>.';

/**
 * The doctor finding for the public address. Nothing is checked while the public listener is off.
 * The stored setting is checked when there is one; otherwise the environment variable is.
 */
export function publicBaseUrlFindings(input: { stored?: string; env: Env; publicListener: boolean }): InstallFinding[] {
  if (!input.publicListener) return [];
  const id = 'install.public_base_url' as const;
  const fromEnv = input.env[PUBLIC_BASE_URL_ENV];
  const source = input.stored !== undefined ? 'the stored setting' : `the environment variable ${PUBLIC_BASE_URL_ENV}`;
  const value = input.stored ?? (fromEnv === '' ? undefined : fromEnv);
  if (value === undefined) {
    return [
      { id, level: 'fail', message: 'The public listener is on but public_base_url is not set.', fix: SET_COMMAND },
    ];
  }
  try {
    validateOwnUrl(value);
  } catch (error) {
    return [
      { id, level: 'fail', message: `public_base_url (${source}): ${(error as Error).message}`, fix: SET_COMMAND },
    ];
  }
  return [{ id, level: 'ok', message: `public_base_url is an https address, read from ${source}.` }];
}

/** Reads the stored public address of `home` and returns the doctor finding for it. */
export async function installDoctorFindings(
  home: HomePath,
  opts: { env: Env; publicListener: boolean },
): Promise<InstallFinding[]> {
  if (!opts.publicListener) return [];
  const registry = await openInstalledRegistry(home);
  try {
    const { public_base_url: stored } = await readInstallDocument(registry);
    return publicBaseUrlFindings({ ...opts, ...(stored === undefined ? {} : { stored }) });
  } finally {
    await registry.close();
  }
}
