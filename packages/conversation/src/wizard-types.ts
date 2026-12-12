// Shared setup-wizard types (D16 to D19). They live in the engine so an
// adapter descriptor can carry its own wizard steps; the application's wizard
// (F6) renders them and may extend them in a recorded amendment.

/**
 * The answers collected so far, keyed by field name. Plain data only: a
 * `secret` field's answer is a reference the application resolves, never the
 * value itself.
 */
export type Answers = Readonly<Record<string, string | boolean | undefined>>;

/** One question in a wizard step. `secret` fields are prompted without echo. */
export interface WizardField {
  name: string;
  label: string;
  kind: 'text' | 'secret' | 'choice' | 'boolean';
  required: boolean;
  /** The allowed values of a `choice` field. */
  choices?: readonly string[];
}

/**
 * One wizard step: a titled group of fields. `when` hides the step for the
 * given answers; `check` returns a message when the answers are not usable.
 * Both are pure and must not touch the host.
 */
export interface WizardStep {
  id: string;
  title: string;
  help?: string;
  fields: readonly WizardField[];
  when?(answers: Answers): boolean;
  check?(answers: Answers): string | undefined;
}
