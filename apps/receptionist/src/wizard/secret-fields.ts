// The protected answers of the setup wizard: every `secret` field any registered adapter asks, keyed as
// in the answers document. Both `wizard.next` and the operator API use it to refuse a protected value
// that came from a browser, by its key alone.
import type { AdapterDescriptor, AdapterGuide, Registry } from '@cardea/conversation';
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

/**
 * One key box as the browser draws it (PANT-3412): the field's own label, one plain sentence from the adapter's
 * secret declaration and, from its guide, the page that shows the key and what the key looks like.
 */
export interface KeyField {
  name: string;
  label: string;
  required: boolean;
  about: string;
  link?: string;
  looks_like?: string;
}

/**
 * The guide's page for one key: the step that names its box, else the last step with a page. A sign-up step is
 * never the key's page: its link may be a referral, and the box has no room for the disclosure (PANT-3528).
 */
function keyPage(guide: AdapterGuide | undefined, label: string): string | undefined {
  if (guide === undefined) return undefined;
  const pages = guide.steps.filter((step) => step.url !== undefined && step.signUp === undefined);
  const named = pages.find((step) => step.text.includes(label));
  return named?.url ?? pages.at(-1)?.url;
}

/** Every key box the adapter's wizard steps ask for, described from its descriptor. Holds no value. */
export function keyFieldsOf(adapter: AdapterDescriptor<string>): KeyField[] {
  const seen = new Set<string>();
  const fields: KeyField[] = [];
  for (const step of adapter.wizardSteps) {
    for (const field of step.fields) {
      if (field.kind !== 'secret' || seen.has(field.name)) continue;
      seen.add(field.name);
      const declared = adapter.secrets.find((one) => one.name === field.name);
      const value = adapter.guide?.values.find((one) => one.field === field.name);
      const link = keyPage(adapter.guide, field.label);
      fields.push({
        name: field.name,
        label: field.label,
        required: field.required === true,
        about: declared?.purpose ?? `The ${field.label} ${adapter.title} gives you.`,
        ...(link === undefined ? {} : { link }),
        ...(value === undefined ? {} : { looks_like: value.looksLike }),
      });
    }
  }
  return fields;
}
