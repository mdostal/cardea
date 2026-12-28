// Whether a wizard step waits for a protected value, typed at a terminal (SecretHandOff) or, for a change that waits
// for approval, by the person approving it (PANT-3412).
import type { WizardNext, WizardStepView } from '../api/operations';

/** True when a step asks for a required protected value that is not held yet: only a person at a terminal moves it on. */
export function waitsForProtectedValue(step: WizardStepView, plan: Pick<WizardNext, 'protected_values'>): boolean {
  return step.fields.some((field) => {
    if (field.kind !== 'secret' || !field.required) return false;
    const held = plan.protected_values.find((value) => value.field === field.name);
    return held === undefined || !(held.present || held.after_apply || held.at_approval);
  });
}
