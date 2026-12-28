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

/** One numbered step of a guide, in plain words, with the exact page where it is done. */
export interface GuideStep {
  text: string;
  /** The direct page: sign up, add credit or a payment method, the page that shows the key. */
  url?: string;
  /** Set on the step that makes the account: the provider's name in the app's table of sign-up links. */
  signUp?: string;
  /** Shown next to the page when the link may earn the app's makers something (a referral link). */
  disclosure?: string | undefined;
}

/** Which value goes in which box, and what it looks like. `field` is a field name of the adapter's steps. */
export interface GuideValue {
  field: string;
  /** Where on the provider's pages the value is shown. */
  where: string;
  /** What it looks like, so a wrong value is spotted before it is typed: "starts with sk-ant-". */
  looksLike: string;
}

/** The result of a guide's live check: the reason is plain words, and `redo` is the number of the step to do again. */
export type GuideCheckResult = { ok: true; detail?: string } | { ok: false; reason: string; redo: number };

/**
 * How a new operator gets what an adapter needs from its provider (PANT-3360): every adapter that
 * needs an account carries one, and a test holds every such adapter to it. The setup wizard shows it
 * on the step named by `step` at the terminal and in the browser.
 */
export interface AdapterGuide {
  /** The provider, as the operator knows it: "Plivo". */
  provider: string;
  /** What it costs before anything is bought, including what is free. */
  cost: string;
  /** In order, from making the account to the page that shows the key. */
  steps: readonly GuideStep[];
  /** One entry per value the steps ask for. */
  values: readonly GuideValue[];
  /** The adapter's wizard step that shows the guide; the first step with a secret field when left out. */
  step?: string;
  /** The fields `check` needs, all typed, before the wizard runs it. */
  checkFields?: readonly string[];
  /**
   * A live check of the typed values against the provider, read-only. It must not buy, change or
   * store anything; `send` (the host's fetch) is passed in so a test can stand in for the provider.
   */
  check?(values: Readonly<Record<string, string>>, send: GuideFetch): Promise<GuideCheckResult>;
}

/**
 * The one request a guide's live check may make. The app passes the host's fetch in; the engine names
 * no host globals, so this is only the shape a check uses.
 */
export type GuideFetch = (
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string },
) => Promise<{ status: number; ok: boolean; json(): Promise<unknown> }>;
