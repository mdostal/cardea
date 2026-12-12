// Where the screening config comes from (s1-screening-policy). A file for
// development and tests; the receptionist's settings document otherwise.
//
// The settings source is written against a narrow seam until the foundation
// settings model (f5-settings-model, f5-safety-settings) is on `dev`: the
// scope gives read and write of the settings document, and a write that
// changes the screening block or the operator segments needs the typed
// confirmation. When the foundation lands, its scope satisfies this seam.
import { readFile } from 'node:fs/promises';
import { ConfirmationRequiredError } from '../operations/registry.js';
import { parseScreeningConfig, type ScreeningSetup } from './config.js';

export interface ConfigSource {
  load(): Promise<ScreeningSetup>;
}

/** Reads a JSON file of `ScreeningConfig` input; development and tests only. */
export function fileConfigSource(path: string): ConfigSource {
  return {
    async load() {
      return parseScreeningConfig(JSON.parse(await readFile(path, 'utf8')));
    },
  };
}

/** The current version of the `response_rules.screening` block. */
export const SCREENING_SETTINGS_VERSION = 1;

/** The parts of the settings document this source touches; every other key is carried through untouched. */
export interface ScreeningSettingsDocument {
  response_rules?: { screening?: Record<string, unknown>; [key: string]: unknown };
  safety?: { operator_segments?: readonly string[]; [key: string]: unknown };
  [key: string]: unknown;
}

/** The seam on the foundation's per-receptionist settings scope. */
export interface ScreeningSettingsScope {
  readSettings(): Promise<ScreeningSettingsDocument>;
  writeSettings(document: ScreeningSettingsDocument): Promise<void>;
}

export interface SettingsConfigSource extends ConfigSource {
  /**
   * Writes `config` back. A change to the screening block or the operator
   * segments throws `ConfirmationRequiredError` unless `confirmed`; keys this
   * version does not know are preserved (B5.7).
   */
  save(config: ScreeningSetup, opts?: { confirmed?: boolean }): Promise<void>;
}

const KNOWN_KEYS = [
  'receptionistName',
  'fitCriteria',
  'questions',
  'forwardTargets',
  'greeting',
  'closingLines',
] as const;

export function settingsConfigSource(scope: ScreeningSettingsScope): SettingsConfigSource {
  return {
    async load() {
      return fromDocument(await scope.readSettings());
    },

    async save(config, opts = {}) {
      // Validates what is written; the stored form is the parsed one, defaults filled.
      const valid = parseScreeningConfig(config);
      const document = await scope.readSettings();
      const next = {
        ...document.response_rules?.screening,
        ...known(valid as unknown as Record<string, unknown>),
        version: SCREENING_SETTINGS_VERSION,
      };
      const segments = [...valid.operatorSegments];

      let current: ScreeningSetup | undefined;
      try {
        current = fromDocument(document);
      } catch {
        // An invalid stored config counts as changed.
      }
      const changed = current === undefined || stableJson(current) !== stableJson(valid);
      if (changed && opts.confirmed !== true) {
        throw new ConfirmationRequiredError(
          'settings.set',
          'change the screening rules or forward targets; calls may be forwarded differently',
          false,
        );
      }

      await scope.writeSettings({
        ...document,
        response_rules: { ...document.response_rules, screening: next },
        safety: { ...document.safety, operator_segments: segments },
      });
    },
  };
}

function fromDocument(document: ScreeningSettingsDocument): ScreeningSetup {
  return parseScreeningConfig({
    ...known(document.response_rules?.screening ?? {}),
    operatorSegments: document.safety?.operator_segments ?? [],
  });
}

function known(block: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of KNOWN_KEYS) if (block[key] !== undefined) out[key] = block[key];
  return out;
}

function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, inner) =>
    inner && typeof inner === 'object' && !Array.isArray(inner)
      ? Object.fromEntries(Object.entries(inner).sort(([a], [b]) => a.localeCompare(b)))
      : inner,
  );
}
