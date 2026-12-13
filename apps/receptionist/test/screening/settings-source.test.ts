// Runs against the settings seam in src/settings/screening-source.ts; the foundation
// settings model (f5-settings-model, f5-safety-settings) will satisfy it.
import { describe, expect, it } from 'vitest';
import { ConfirmationRequiredError } from '../../src/operations/registry.js';
import {
  type ScreeningSettingsDocument,
  type ScreeningSettingsScope,
  settingsConfigSource,
} from '../../src/settings/screening-source.js';
import { baseInput, FICTIONAL_E164 } from './fixtures.js';

function memoryScope(initial: ScreeningSettingsDocument): ScreeningSettingsScope & { doc: ScreeningSettingsDocument } {
  const scope = {
    doc: structuredClone(initial),
    async readSettings() {
      return structuredClone(scope.doc);
    },
    async writeSettings(document: ScreeningSettingsDocument) {
      scope.doc = structuredClone(document);
    },
  };
  return scope;
}

describe('settings config source', () => {
  it('settings source round trip and confirmation', async () => {
    const { operatorSegments, ...screening } = baseInput();
    const scope = memoryScope({
      other: { kept: true },
      response_rules: { other_rule: { version: 3 }, screening: { version: 1, futureKey: 'kept', ...screening } },
      safety: { operator_segments: operatorSegments, monitor: 'on' },
    });
    const source = settingsConfigSource(scope);

    const loaded = await source.load();
    expect(loaded.operatorSegments).toEqual(operatorSegments);
    expect(loaded.forwardTargets[0]?.e164).toBe(FICTIONAL_E164);

    // Unchanged: saves without confirmation and keeps every key it does not know.
    await source.save(loaded);
    expect(scope.doc.response_rules?.screening?.futureKey).toBe('kept');
    expect(scope.doc.response_rules?.screening?.version).toBe(1);
    expect(scope.doc.response_rules?.other_rule).toEqual({ version: 3 });
    expect(scope.doc.safety?.monitor).toBe('on');
    expect(scope.doc.other).toEqual({ kept: true });

    // A changed forward target needs the typed confirmation.
    const [desk] = loaded.forwardTargets;
    if (desk === undefined) throw new Error('fixture has a target');
    const retargeted = { ...loaded, forwardTargets: [{ ...desk, id: 'front-desk' }] };
    const before = structuredClone(scope.doc);
    await expect(source.save(retargeted)).rejects.toBeInstanceOf(ConfirmationRequiredError);
    expect(scope.doc).toEqual(before);
    await source.save(retargeted, { confirmed: true });
    expect((await source.load()).forwardTargets[0]?.id).toBe('front-desk');
    expect(scope.doc.response_rules?.screening?.futureKey).toBe('kept');

    // So does a change to the operator segments.
    const resegmented = { ...(await source.load()), operatorSegments: ['Independent publishers'] };
    await expect(source.save(resegmented)).rejects.toBeInstanceOf(ConfirmationRequiredError);
    await source.save(resegmented, { confirmed: true });
    expect(scope.doc.safety?.operator_segments).toEqual(['Independent publishers']);
  });
});
