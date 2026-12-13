// The protected answers of the setup wizard: every `secret` field any registered adapter asks, keyed as
// in the answers document. Both `wizard.next` and the operator API use it to refuse a protected value
// that came from a browser, by its key alone.
import type { Registry } from '@cardea/conversation';
import { adapterFieldKey } from './plan.js';

export interface SecretField {
  adapterId: string;
  capability: string;
  name: string;
}

/** Every `secret` field any registered adapter asks, keyed as in the answers, with its adapter. */
export function secretFields(registry: Registry): Map<string, SecretField> {
  const keys = new Map<string, SecretField>();
  for (const capability of registry.capabilities) {
    for (const adapter of registry.byCapability(capability)) {
      for (const step of adapter.wizardSteps) {
        for (const field of step.fields) {
          if (field.kind !== 'secret') continue;
          keys.set(adapterFieldKey(adapter.id, field.name), { adapterId: adapter.id, capability, name: field.name });
        }
      }
    }
  }
  return keys;
}

/** The protected field `key` answers, inline or as a `_FILE` reference; undefined for any other key. */
export function secretFieldOf(fields: ReadonlyMap<string, SecretField>, key: string): SecretField | undefined {
  return fields.get(key) ?? fields.get(key.replace(/_FILE$/, ''));
}
