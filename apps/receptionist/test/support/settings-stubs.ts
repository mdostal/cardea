// Settings and setup services for tests that exercise other operations: every call is refused.
import type { AnswerRuleSettings, OperationServices, SettingsServices } from '../../src/operations/types.js';

const unused = async () => ({ ok: false as const, reason: 'not used in this test' });

export const unusedSettingsServices: SettingsServices & AnswerRuleSettings = {
  showSettings: unused,
  setSetting: unused,
  setAdapter: unused,
  showInstallSettings: unused,
  setInstallSetting: unused,
  showAnswerRules: unused,
  previewAnswerRules: unused,
  setAnswerRules: unused,
  previewAccountRules: unused,
  setAccountRules: unused,
};

export const unusedSetupServices: Pick<OperationServices, 'initInstance' | 'createReceptionist' | 'settingsWizard'> = {
  initInstance: unused,
  createReceptionist: unused,
  settingsWizard: unused,
};
