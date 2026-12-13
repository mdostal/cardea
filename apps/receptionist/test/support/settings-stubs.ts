// Settings and setup services for tests that exercise other operations: every call is refused.
import type { OperationServices, SettingsServices } from '../../src/operations/types.js';

const unused = async () => ({ ok: false as const, reason: 'not used in this test' });

export const unusedSettingsServices: SettingsServices = {
  showSettings: unused,
  setSetting: unused,
  setAdapter: unused,
  showInstallSettings: unused,
  setInstallSetting: unused,
};

export const unusedSetupServices: Pick<OperationServices, 'initInstance' | 'createReceptionist' | 'settingsWizard'> = {
  initInstance: unused,
  createReceptionist: unused,
  settingsWizard: unused,
};
