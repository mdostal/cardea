// The install-level settings document (B5.14): `{ public_base_url? }`, stored in the registry file.
// The stored address is what `doctor` checks when the public listener is on; the environment
// variable CARDEA_PUBLIC_BASE_URL stays as the fallback for an install that has stored none.
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import type { HomePath } from '../home/resolve.js';
import { INSTANCE_DB, openSystemStore, type SystemStore } from '../store/system-store.js';
import { validateOwnUrl } from '../tunnel/own-url.js';
import { SettingsError } from './schema.js';

export const INSTALL_KEYS = ['public_base_url'] as const;
export type InstallKey = (typeof INSTALL_KEYS)[number];

export const PUBLIC_BASE_URL_ENV = 'CARDEA_PUBLIC_BASE_URL';

export interface InstallDocument {
  /** An https URL with no credentials, query or fragment. */
  public_base_url?: string;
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
  if (key !== 'public_base_url') {
    throw new SettingsError(`that is not an install-level setting; choose one of: ${INSTALL_KEYS.join(', ')}`);
  }
  return { key, value: checkedPublicBaseUrl(value) };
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
  return stored.public_base_url === undefined ? {} : { public_base_url: stored.public_base_url };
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
