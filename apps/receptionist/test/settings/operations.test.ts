import { describe, expect, it } from 'vitest';
import { createProgram } from '../../src/cli/program.js';
import { coreServices } from '../../src/core/init.js';
import { receptionistStatus } from '../../src/core/status.js';
import { rotateOperatorToken } from '../../src/core/token.js';
import { operationOf } from '../../src/operations/commander.js';
import { operations } from '../../src/operations/index.js';
import { settingsInstallSetOperation } from '../../src/operations/ops/settings.js';
import { isScriptable } from '../../src/operations/registry.js';
import { unusedSettingsServices, unusedSetupServices } from '../support/settings-stubs.js';
import { testMechanism } from './helpers.js';

describe('R0.15 settings: the settings commands are operations (D27)', () => {
  it('five operations with scopes and confirm declarations, each wrapped by one command', () => {
    const op = (name: string) => {
      const found = operations.get(name);
      if (found === undefined) throw new Error(`${name} is not registered`);
      return found;
    };
    // Reading needs read; anything that changes state needs write or admin.
    expect(op('settings.show').scopes).toEqual(['read']);
    expect(op('settings.install.show').scopes).toEqual(['read']);
    expect(op('settings.set').scopes).toEqual(['write']);
    expect(op('settings.adapter').scopes).toEqual(['admin']);
    expect(op('settings.install.set').scopes).toEqual(['admin']);

    // B5.3: raising the level or letting the receptionist respond is confirmed, by a person or --yes.
    // B5.24, B5.27: any recording or safety change is confirmed, by a person only. Nothing else is.
    const set = op('settings.set').confirm;
    if (set === undefined) throw new Error('settings.set declares no confirmation');
    const input = (key: string, value: string) => ({ slug: 'studio', key, value });
    for (const [key, value] of [['level', 'responding']] as const) {
      expect(set.required(input(key, value)), key).toBe(true);
      expect(isScriptable(set, input(key, value)), key).toBe(true);
    }
    for (const [key, value] of [
      ['response_rules.may_respond', 'true'],
      ['recording.announce', 'true'],
      ['recording.audio_default', 'unset'],
      ['safety.rules_version', '1'],
      ['safety.operator_segments.remove', '1'],
    ] as const) {
      expect(set.required(input(key, value)), key).toBe(true);
      expect(isScriptable(set, input(key, value)), key).toBe(false);
    }
    for (const [key, value] of [
      ['level', 'basic'],
      ['response_rules.may_respond', 'false'],
      ['type', 'full'],
      ['recording.video_default', 'true'],
      ['constructor', 'responding'],
    ] as const) {
      expect(set.required(input(key, value)), key).toBe(false);
    }
    // B5.15: a choice of adapter is always confirmed, with the statement about data at rest and new writes.
    const adapter = op('settings.adapter').confirm;
    const choice = { slug: 'studio', capability: 'memory', adapter: 'memory.other' };
    expect(adapter?.scriptable).toBe(true);
    expect(adapter?.required(choice)).toBe(true);
    expect(adapter?.describe(choice)).toMatch(
      /stays at rest where it is and is not read.*receives all writes from now on/,
    );
    const install = op('settings.install.set').confirm;
    expect(install?.required({ key: 'knowledge_levels' })).toBe(true);
    expect(install?.required({ key: 'public_base_url' })).toBe(false);
    for (const name of ['settings.show', 'settings.install.show']) {
      expect(op(name).confirm, name).toBeUndefined();
    }

    // Each command of `cardea settings` wraps exactly its operation.
    const program = createProgram({
      registry: operations,
      services: {
        ...coreServices,
        receptionistStatus,
        rotateOperatorToken,
        doctor: async () => [],
        ...unusedSetupServices,
        ...testMechanism().services,
        ...unusedSettingsServices,
      },
      env: {},
      stdout: () => {},
      stderr: () => {},
      setExitCode: () => {},
    });
    const settings = program.commands.find((command) => command.name() === 'settings');
    const leaf = (...path: string[]) =>
      path.reduce((command, name) => command?.commands.find((sub) => sub.name() === name), settings);
    expect(
      [['show'], ['set'], ['adapter'], ['install', 'show'], ['install', 'set']].map((path) => {
        const command = leaf(...path);
        return command === undefined ? undefined : operationOf(command);
      }),
    ).toEqual(['settings.show', 'settings.set', 'settings.adapter', 'settings.install.show', 'settings.install.set']);
  });
});

describe('the approval of an install setting', () => {
  it('names the setting and its value, so a changed address is seen before it applies', () => {
    expect(
      settingsInstallSetOperation.confirm?.describe({ key: 'flayr.base_url', value: 'https://flayr.example.com' }),
    ).toBe('Run settings.install.set: flayr.base_url to "https://flayr.example.com".');
  });
});
