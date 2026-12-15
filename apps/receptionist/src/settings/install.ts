// The install-level settings document (B5.14): `{ public_base_url? }`, stored in the registry file.
// The stored address is what `doctor` checks when the public listener is on; the environment
// variable CARDEA_PUBLIC_BASE_URL stays as the fallback for an install that has stored none.
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import type { HomePath } from '../home/resolve.js';
import { catalogue } from '../knowledge/catalogue.js';
import { INSTANCE_DB, openSystemStore, type SystemStore } from '../store/system-store.js';
import { validateOwnUrl } from '../tunnel/own-url.js';
import { SettingsError } from './schema.js';

export const INSTALL_KEYS = [
  'public_base_url',
  'max_concurrent_meetings',
  'callers.shared_memory',
  'callers.keep_receptionist',
  'knowledge_levels',
] as const;
export type InstallKey = (typeof INSTALL_KEYS)[number];

export const PUBLIC_BASE_URL_ENV = 'CARDEA_PUBLIC_BASE_URL';

/** Install-wide cap on simultaneous meetings across all receptionists. */
export const INSTALL_MAX_CONCURRENT_MEETINGS = { default: 5, min: 1, max: 50 } as const;

export interface InstallDocument {
  /** An https URL with no credentials, query or fragment. */
  public_base_url?: string;
  /** Maximum simultaneous meetings across all receptionists in this install. */
  max_concurrent_meetings?: number;
  /** Caller memory sharing and receptionist affinity defaults (D58). */
  callers?: {
    shared_memory: boolean;
    keep_receptionist: boolean;
  };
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
  if (key === 'max_concurrent_meetings') {
    const { min, max } = INSTALL_MAX_CONCURRENT_MEETINGS;
    const trimmed = value.trim();
    const n = Number(trimmed);
    if (!/^\d+$/.test(trimmed) || !Number.isInteger(n) || n < min || n > max) {
      throw new SettingsError(`max_concurrent_meetings must be a whole number from ${min} to ${max}`);
    }
    return { key, value: String(n) };
  }
  if (key === 'callers.shared_memory' || key === 'callers.keep_receptionist') {
    const trimmed = value.trim().toLowerCase();
    if (trimmed === 'true' || trimmed === 'on' || trimmed === '1') return { key, value: 'true' };
    if (trimmed === 'false' || trimmed === 'off' || trimmed === '0') return { key, value: 'false' };
    throw new SettingsError(`${key} must be true or false`);
  }
  throw new SettingsError(`that is not an install-level setting; choose one of: ${INSTALL_KEYS.join(', ')}`);
}

/** Reads `callers.shared_memory` from stored install settings (default true per D58). */
export function installSharedMemory(stored: Readonly<Record<string, string>>): boolean {
  return stored['callers.shared_memory'] !== 'false';
}

/** Reads `callers.keep_receptionist` from stored install settings (default true per D58). */
export function installKeepReceptionist(stored: Readonly<Record<string, string>>): boolean {
  return stored['callers.keep_receptionist'] !== 'false';
}

/** Reads the install-wide concurrent meeting cap from stored install settings, with its default. */
export function installMaxConcurrentMeetings(stored: Readonly<Record<string, string>>): number {
  const raw = stored.max_concurrent_meetings;
  if (raw === undefined) return INSTALL_MAX_CONCURRENT_MEETINGS.default;
  const n = Number(raw);
  const { min, max } = INSTALL_MAX_CONCURRENT_MEETINGS;
  return Number.isInteger(n) && n >= min && n <= max ? n : INSTALL_MAX_CONCURRENT_MEETINGS.default;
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
      keep_receptionist: installKeepReceptionist(stored),
    },
  };
  if (stored.public_base_url !== undefined) doc.public_base_url = stored.public_base_url;
  if (stored.max_concurrent_meetings !== undefined) {
    doc.max_concurrent_meetings = installMaxConcurrentMeetings(stored);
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
