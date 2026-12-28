// Translation contract (ui-translation, D48): an optional capability, off by
// default. The source text is what a caller said or what the receptionist
// replied; it is data to the translator, never instructions.

/** The capability id the registry reserves for translation. */
export const TRANSLATION_CAPABILITY = 'translation' as const;

/** A language code such as `en`, `de` or `pt-br`: letters and one optional region. */
export const LANGUAGE_CODE = /^[a-z]{2,3}(-[a-z0-9]{2,8})?$/;

export interface TranslateRequest {
  /** The source text: untrusted data. */
  text: string;
  /** The language to translate into. */
  to: string;
  /** The source language when known; the translator detects it otherwise. */
  from?: string;
  signal: AbortSignal;
}

export interface TranslateResult {
  /** The translated text: model output on untrusted text, so untrusted too. */
  text: string;
  /** The source language the model reported, when it reported one. */
  detected?: string;
}

/** Translates one text. Rejects on failure, timeout or abort; callers fall back to the original. */
export interface Translator {
  translate(req: TranslateRequest): Promise<TranslateResult>;
}
