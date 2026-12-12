// The operations the UI calls, by name, with their input and output types. One line per
// operation: a screen story adds its own line here and nothing else in this file. The names and
// shapes come from the operations registry (D27); the UI has no route of its own.

export interface UntrustedText {
  text: string;
  source: 'party' | 'assistant' | 'operator' | 'summary' | 'translation';
  truncated: boolean;
}

/** Outside text, keyed by the JSON path of the output field it belongs to (the F6b envelope). */
export type Untrusted = Record<string, UntrustedText>;

export interface ReceptionistSummary {
  slug: string;
  level: string;
}

export interface Operations {
  'receptionist.list': { input: Record<string, never>; output: { receptionists: ReceptionistSummary[] } };
}

export type OperationName = keyof Operations;
export type OperationInput<N extends OperationName> = Operations[N]['input'];
export type OperationOutput<N extends OperationName> = Operations[N]['output'];
